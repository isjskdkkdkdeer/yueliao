import { useEffect, useRef, useState } from "react";
import { Glass } from "glisse";
import { api } from "./api";
import { t } from "./i18n";
import { MIC_AUDIO_CONSTRAINTS } from "./mic";
import { I, vibrate } from "./ui";
import { callProbeEndpoint, probeCallService } from "./rtc-probe";

/* Pre-call device self-check (Google Meet's green room / Linphone's
   self-test): camera, microphone, speaker and network are probed
   with the real device APIs BEFORE dialling, so a failure surfaces
   here instead of mid-call. Honesty rule: anything the browser
   cannot actually verify reads 不可用 / 未测试 — nothing is ever
   pre-ticked as passed. The speaker check is a real test tone the
   user must confirm hearing; the network check times a real fetch
   to this deployment’s configured call service. It is advisory,
   not proof that WebRTC can connect. */

type CheckState = "pending" | "checking" | "pass" | "fail" | "unavailable" | "untested";

interface Check {
  id: "camera" | "mic" | "speaker" | "network";
  label: string;
  state: CheckState;
  detail: string;
  fix?: string;
}

/* Built by a function, not a module-level constant, so the
   labels/details resolve through t() in the UI language that is
   current when the sheet opens. */
function initialChecks(): Check[] {
  return [
    { id: "camera", label: t("摄像头"), state: "pending", detail: t("等待检测") },
    { id: "mic", label: t("麦克风"), state: "pending", detail: t("等待检测") },
    { id: "speaker", label: t("扬声器"), state: "untested", detail: t("播放测试音后请确认是否听到") },
    { id: "network", label: t("网络"), state: "pending", detail: t("等待检测") },
  ];
}

export function PreCallCheck({
  contactName,
  kind,
  onConfirm,
  onCancel,
}: {
  contactName: string;
  kind: "video" | "voice";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [checks, setChecks] = useState<Check[]>(() => {
    const initial = initialChecks();
    return kind === "voice"
      ? initial.map((c) =>
          c.id === "camera"
            ? { ...c, state: "unavailable" as CheckState, detail: t("语音通话不需要摄像头") }
            : c,
        )
      : initial;
  });
  const [running, setRunning] = useState(false);
  const runRef = useRef<AbortController | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const setCheck = (id: Check["id"], patch: Partial<Check>) =>
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const runChecks = async () => {
    runRef.current?.abort();
    const run = new AbortController();
    runRef.current = run;
    setRunning(true);
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) {
      setCheck("camera", {
        state: "unavailable",
        detail: t("不可用：此浏览器没有提供设备访问接口"),
        fix: t("换用 Chrome / Safari 等现代浏览器再试"),
      });
      setCheck("mic", {
        state: "unavailable",
        detail: t("不可用：此浏览器没有提供设备访问接口"),
        fix: t("换用 Chrome / Safari 等现代浏览器再试"),
      });
    } else {
      // Camera and mic are probed SEPARATELY so one denied device
      // doesn't mask the other's real state.
      if (kind === "video") {
        setCheck("camera", { state: "checking", detail: t("正在请求摄像头…") });
        try {
          const s = await md.getUserMedia({ video: true, audio: false });
          const live = s.getVideoTracks().some((t) => t.readyState === "live");
          s.getTracks().forEach((track) => track.stop());
          if (run.signal.aborted) return;
          setCheck("camera", live
            ? { state: "pass", detail: t("已就绪") }
            : { state: "fail", detail: t("摄像头没有画面"), fix: t("检查摄像头是否被其他应用占用") });
        } catch {
          if (run.signal.aborted) return;
          setCheck("camera", {
            state: "fail",
            detail: t("不可用：权限被拒或没有摄像头"),
            fix: t("在浏览器地址栏的站点设置里允许摄像头，然后重新检测"),
          });
        }
      }
      setCheck("mic", { state: "checking", detail: t("正在请求麦克风…") });
      try {
        // Probe with the call's real capture constraints (AEC /
        // noise suppression / AGC on, mic.ts) so the check tests
        // the processing chain the call will actually use. The
        // probe's tracks are stopped before dialling — the call
        // itself still captures exactly once.
        const s = await md.getUserMedia({
          video: false,
          audio: MIC_AUDIO_CONSTRAINTS,
        });
        const live = s.getAudioTracks().some((t) => t.readyState === "live");
        s.getTracks().forEach((track) => track.stop());
        if (run.signal.aborted) return;
        setCheck("mic", live
          ? { state: "pass", detail: t("已就绪") }
          : { state: "fail", detail: t("麦克风没有声音输入"), fix: t("检查麦克风是否被占用或静音") });
      } catch {
        if (run.signal.aborted) return;
        setCheck("mic", {
          state: "fail",
          detail: t("不可用：权限被拒或没有麦克风"),
          fix: t("在浏览器地址栏的站点设置里允许麦克风，然后重新检测"),
        });
      }
    }
    setCheck("network", { state: "checking", detail: t("正在测延迟…") });
    const infoTimeout = window.setTimeout(() => run.abort(), 6000);
    try {
      const info = await api.livekitDiagInfo({}, { signal: run.signal });
      if (run.signal.aborted) return;
      window.clearTimeout(infoTimeout);
      const endpoint = info.configured ? callProbeEndpoint(info.ws_url) : null;
      if (!endpoint) {
        setCheck("network", {
          state: "unavailable",
          detail: t("通话服务未就绪，请联系管理员配置"),
        });
        return;
      }
      const probe = await probeCallService(endpoint, run.signal);
      if (run.signal.aborted) return;
      if (probe.kind === "response" && probe.status >= 200 && probe.status < 300) {
        setCheck("network", {
          state: probe.ms <= 800 ? "pass" : "untested",
          detail: t("HTTP 响应约 {ms} ms，实际通话连接未测试", { ms: probe.ms }),
        });
      } else {
        setCheck("network", {
          state: "untested",
          detail: probe.kind === "response"
            ? t("通话服务已响应（HTTP {status}），实际通话连接未测试", { status: probe.status })
            : t("浏览器未能确认通话服务是否可达，实际通话连接未测试"),
          fix: t("仍可尝试拨打；检测可能受浏览器跨域规则或网络影响"),
        });
      }
    } catch {
      if (runRef.current === run) {
        setCheck("network", {
          state: "untested",
          detail: t("无法读取通话服务配置，请检查网络后重试"),
        });
      }
    } finally {
      window.clearTimeout(infoTimeout);
      if (runRef.current === run) setRunning(false);
    }
  };

  useEffect(() => {
    void runChecks();
    return () => {
      runRef.current?.abort();
      runRef.current = null;
      void audioCtxRef.current?.close().catch(() => {});
    };
    // Runs once on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const playTone = () => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        setCheck("speaker", {
          state: "unavailable",
          detail: t("不可用：此浏览器没有音频播放接口"),
        });
        return;
      }
      const ctx = audioCtxRef.current ?? new Ctx();
      audioCtxRef.current = ctx;
      void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.7);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.75);
      setCheck("speaker", { state: "untested", detail: t("已播放测试音，你听到声音了吗？") });
    } catch {
      setCheck("speaker", {
        state: "unavailable",
        detail: t("不可用：测试音播放失败"),
        fix: t("检查设备音量与静音开关"),
      });
    }
  };

  const iconFor = (c: Check) =>
    c.state === "pass" ? (
      <span className="text-[var(--green)]">{I.check(18)}</span>
    ) : c.state === "fail" ? (
      <span className="text-[var(--red)]">{I.alert(18)}</span>
    ) : c.state === "checking" ? (
      <span className="vt-blink inline-block h-2.5 w-2.5 rounded-full bg-[var(--orange)]" />
    ) : (
      <span className="text-[var(--faint)]">{I.clock(18)}</span>
    );

  const anyFail = checks.some((c) => c.state === "fail");

  return (
    <div className="absolute inset-0 z-40" role="dialog" aria-modal="true" aria-label={t("通话前设备自检")}>
      <button
        type="button"
        aria-label={t("取消自检")}
        onClick={onCancel}
        className="vt-fade-in absolute inset-0 h-full w-full cursor-default bg-black/40"
      />
      <Glass
        variant="regular"
        className="vt-dialog glisse-surface vt-sheet-up absolute inset-x-0 bottom-0 max-h-[88%] overflow-y-auto rounded-t-[28px] px-5 pt-1 pb-safe"
      >
        <div className="mx-auto flex h-9 w-full items-start justify-center pt-2">
          <span className="vt-grab block h-[5px] w-9 rounded-full" />
        </div>
        <h2 className="text-center text-lg font-semibold text-[var(--text)]">
          {t("拨打前自检")}
        </h2>
        <p className="mt-1 text-center text-sm text-[var(--dim)]">
          {t("给 {name} 打{kind}电话前，先确认设备和网络", {
            name: contactName,
            kind: t(kind === "video" ? "视频" : "语音"),
          })}
        </p>
        <ul className="mt-4 flex flex-col">
          {checks.map((c, i) => (
            <li key={c.id}>
              <div className="flex items-start gap-3 py-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center">{iconFor(c)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-base font-medium text-[var(--text)]">{c.label}</p>
                  <p className="text-sm leading-relaxed text-[var(--dim)]">{c.detail}</p>
                  {c.fix ? (
                    <p className="text-sm leading-relaxed text-[var(--orange)]">{c.fix}</p>
                  ) : null}
                  {c.id === "speaker" && c.state !== "pass" ? (
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        onClick={playTone}
                        className="lg-press rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-medium text-[var(--accent)]"
                      >
                        {t("播放测试音")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCheck("speaker", { state: "pass", detail: t("已确认能听到测试音") })}
                        className="lg-press rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
                      >
                        {t("听到了")}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCheck("speaker", {
                            state: "fail",
                            detail: t("没听到测试音"),
                            fix: t("调高音量、关掉静音，或检查蓝牙耳机是否连着别的设备"),
                          })
                        }
                        className="lg-press rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-medium text-[var(--text)]"
                      >
                        {t("没听到")}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
              {i < checks.length - 1 ? <div className="vt-hairline ml-9" /> : null}
            </li>
          ))}
        </ul>
        {anyFail ? (
          <p role="alert" className="pt-1 text-sm leading-relaxed text-[var(--red)]">
            {t("有项目未通过：可以先按上面的指引修复并重新检测，也可以照常拨打（通话里可能没画面 / 没声音 / 连不上）。")}
          </p>
        ) : null}
        <div className="mt-4 flex gap-2.5 pb-4">
          <button
            type="button"
            onClick={onCancel}
            className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-5 py-3.5 text-base font-semibold text-[var(--text)]"
            style={{ borderWidth: "0.5px" }}
          >
            {t("取消")}
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runChecks()}
            className="lg-press rounded-2xl bg-[var(--surface-2)] px-5 py-3.5 text-base font-semibold text-[var(--accent)] disabled:opacity-40"
          >
            {t("重新检测")}
          </button>
          <button
            type="button"
            onClick={() => {
              vibrate(8);
              runRef.current?.abort();
      runRef.current = null;
              onConfirm();
            }}
            className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold"
          >
            {t("开始通话")}
          </button>
        </div>
      </Glass>
    </div>
  );
}
