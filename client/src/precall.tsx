import { useEffect, useRef, useState } from "react";
import { Glass } from "glisse";
import { api } from "./api";
import { MIC_AUDIO_CONSTRAINTS } from "./mic";
import { I, vibrate } from "./ui";

/* Pre-call device self-check (Google Meet's green room / Linphone's
   self-test): camera, microphone, speaker and network are probed
   with the real device APIs BEFORE dialling, so a failure surfaces
   here instead of mid-call. Honesty rule: anything the browser
   cannot actually verify reads 不可用 / 未测试 — nothing is ever
   pre-ticked as passed. The speaker check is a real test tone the
   user must confirm hearing; the network check times a real fetch
   to the call server (or LiveKit's public host when the service is
   not configured yet). */

type CheckState = "pending" | "checking" | "pass" | "fail" | "unavailable" | "untested";

interface Check {
  id: "camera" | "mic" | "speaker" | "network";
  label: string;
  state: CheckState;
  detail: string;
  fix?: string;
}

const INITIAL: Check[] = [
  { id: "camera", label: "摄像头", state: "pending", detail: "等待检测" },
  { id: "mic", label: "麦克风", state: "pending", detail: "等待检测" },
  { id: "speaker", label: "扬声器", state: "untested", detail: "播放测试音后请确认是否听到" },
  { id: "network", label: "网络", state: "pending", detail: "等待检测" },
];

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
  const [checks, setChecks] = useState<Check[]>(
    kind === "voice"
      ? INITIAL.map((c) =>
          c.id === "camera"
            ? { ...c, state: "unavailable" as CheckState, detail: "语音通话不需要摄像头" }
            : c,
        )
      : INITIAL,
  );
  const [running, setRunning] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const setCheck = (id: Check["id"], patch: Partial<Check>) =>
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const runChecks = async () => {
    setRunning(true);
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) {
      setCheck("camera", {
        state: "unavailable",
        detail: "不可用：此浏览器没有提供设备访问接口",
        fix: "换用 Chrome / Safari 等现代浏览器再试",
      });
      setCheck("mic", {
        state: "unavailable",
        detail: "不可用：此浏览器没有提供设备访问接口",
        fix: "换用 Chrome / Safari 等现代浏览器再试",
      });
    } else {
      // Camera and mic are probed SEPARATELY so one denied device
      // doesn't mask the other's real state.
      if (kind === "video") {
        setCheck("camera", { state: "checking", detail: "正在请求摄像头…" });
        try {
          const s = await md.getUserMedia({ video: true, audio: false });
          streamRef.current = s;
          const live = s.getVideoTracks().some((t) => t.readyState === "live");
          setCheck("camera", live
            ? { state: "pass", detail: "已就绪" }
            : { state: "fail", detail: "摄像头没有画面", fix: "检查摄像头是否被其他应用占用" });
          s.getVideoTracks().forEach((t) => t.stop());
        } catch {
          setCheck("camera", {
            state: "fail",
            detail: "不可用：权限被拒或没有摄像头",
            fix: "在浏览器地址栏的站点设置里允许摄像头，然后重新检测",
          });
        }
      }
      setCheck("mic", { state: "checking", detail: "正在请求麦克风…" });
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
        streamRef.current = s;
        const live = s.getAudioTracks().some((t) => t.readyState === "live");
        setCheck("mic", live
          ? { state: "pass", detail: "已就绪" }
          : { state: "fail", detail: "麦克风没有声音输入", fix: "检查麦克风是否被占用或静音" });
        s.getAudioTracks().forEach((t) => t.stop());
      } catch {
        setCheck("mic", {
          state: "fail",
          detail: "不可用：权限被拒或没有麦克风",
          fix: "在浏览器地址栏的站点设置里允许麦克风，然后重新检测",
        });
      }
    }
    // Network: time a real fetch. Target is the configured call
    // server; before configuration it is LiveKit's public host —
    // either way the number is a genuine round trip, labelled with
    // the host actually measured.
    setCheck("network", { state: "checking", detail: "正在测延迟…" });
    try {
      let base = "https://cloud.livekit.io";
      let hostLabel = "cloud.livekit.io";
      try {
        const info = await api.livekitDiagInfo({});
        if (info.configured && info.ws_url) {
          base = info.ws_url.replace(/^wss:/i, "https:").replace(/\/+$/, "");
          hostLabel = info.ws_url.replace(/^wss?:\/\//i, "").replace(/\/.*$/, "");
        }
      } catch {
        /* fall through to the public host */
      }
      const t0 = performance.now();
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 6000);
      await fetch(`${base}/settings/regions`, { signal: ctl.signal, cache: "no-store" });
      clearTimeout(timer);
      const ms = Math.round(performance.now() - t0);
      setCheck("network", {
        state: ms <= 800 ? "pass" : "fail",
        detail: hostLabel === "cloud.livekit.io"
          ? `到公共节点约 ${ms} ms；这不代表通话服务已配置。`
          : `到 ${hostLabel} 约 ${ms} ms`,
        fix: ms > 800 ? "延迟偏高：关代理、靠近路由器或切到 4G/5G 再打" : undefined,
      });
    } catch {
      setCheck("network", {
        state: "fail",
        detail: "未能测到网络延迟",
        fix: "关闭代理 / VPN，或换 Wi-Fi / 切手机流量后重新检测",
      });
    }
    setRunning(false);
  };

  useEffect(() => {
    void runChecks();
    return () => {
      stopTracks();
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
          detail: "不可用：此浏览器没有音频播放接口",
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
      setCheck("speaker", { state: "untested", detail: "已播放测试音，你听到声音了吗？" });
    } catch {
      setCheck("speaker", {
        state: "unavailable",
        detail: "不可用：测试音播放失败",
        fix: "检查设备音量与静音开关",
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
    <div className="absolute inset-0 z-40" role="dialog" aria-modal="true" aria-label="通话前设备自检">
      <button
        type="button"
        aria-label="取消自检"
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
          拨打前自检
        </h2>
        <p className="mt-1 text-center text-sm text-[var(--dim)]">
          给 {contactName} 打{kind === "video" ? "视频" : "语音"}电话前，先确认设备和网络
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
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={playTone}
                        className="lg-press min-h-11 rounded-full bg-[var(--surface-2)] px-3 py-2 text-sm font-medium text-[var(--accent)]"
                      >
                        播放测试音
                      </button>
                      <button
                        type="button"
                        onClick={() => setCheck("speaker", { state: "pass", detail: "已确认能听到测试音" })}
                        className="lg-press min-h-11 rounded-full bg-[var(--surface-2)] px-3 py-2 text-sm font-medium text-[var(--text)]"
                      >
                        听到了
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setCheck("speaker", {
                            state: "fail",
                            detail: "没听到测试音",
                            fix: "调高音量、关掉静音，或检查蓝牙耳机是否连着别的设备",
                          })
                        }
                        className="lg-press min-h-11 rounded-full bg-[var(--surface-2)] px-3 py-2 text-sm font-medium text-[var(--text)]"
                      >
                        没听到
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
            有项目未通过：可以先按上面的指引修复并重新检测，也可以照常拨打（通话里可能没画面 / 没声音 / 连不上）。
          </p>
        ) : null}
        <div className="mt-4 flex gap-2.5 pb-4">
          <button
            type="button"
            onClick={onCancel}
            className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-5 py-3.5 text-base font-semibold text-[var(--text)]"
            style={{ borderWidth: "0.5px" }}
          >
            取消
          </button>
          <button
            type="button"
            disabled={running}
            onClick={() => void runChecks()}
            className="lg-press rounded-2xl bg-[var(--surface-2)] px-5 py-3.5 text-base font-semibold text-[var(--accent)] disabled:opacity-40"
          >
            重新检测
          </button>
          <button
            type="button"
            onClick={() => {
              vibrate(8);
              stopTracks();
              onConfirm();
            }}
            className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold"
          >
            开始通话
          </button>
        </div>
      </Glass>
    </div>
  );
}
