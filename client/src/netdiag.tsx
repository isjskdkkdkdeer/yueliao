import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { I, copyText, vibrate } from "./ui";

/* Weak-network diagnostics (inspired by LiveKit Meet's debug mode
   and Linphone's self-check). Everything here is measured for real
   in THIS browser: timed fetches to the configured LiveKit host's
   /settings/regions endpoint (the same first step the call flow
   itself makes). What a web page genuinely cannot measure is
   labelled as such — packet loss is reported as the request
   failure rate it actually is, and proxy state is an inference
   from reachability, never a fake "detected" claim. Used by
   设置 → 高级设置 → 网络诊断 and by the call screen's failure banner. */

interface DiagRow {
  label: string;
  value: string;
  tone: "ok" | "warn" | "bad" | "dim";
}

export function NetworkDiagnostics({
  onDark = false,
  autoRun = true,
}: {
  /* Rendered over the call stage (dark glass context). */
  onDark?: boolean;
  autoRun?: boolean;
}) {
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<DiagRow[] | null>(null);
  const [advice, setAdvice] = useState<string[]>([]);
  const [report, setReport] = useState("");
  const [copied, setCopied] = useState(false);
  const runIdRef = useRef(0);

  const run = useCallback(async () => {
    const runId = ++runIdRef.current;
    setRunning(true);
    setCopied(false);
    const out: { label: string; value: string; tone: DiagRow["tone"] }[] = [];
    const tips: string[] = [];
    const online = typeof navigator === "undefined" ? true : navigator.onLine;
    out.push({
      label: t("浏览器联网状态"),
      value: online ? t("在线") : t("离线（请先恢复网络）"),
      tone: online ? "ok" : "bad",
    });
    const conn = (
      navigator as Navigator & {
        connection?: { effectiveType?: string; downlink?: number };
      }
    ).connection;
    out.push({
      label: t("连接类型"),
      value: conn?.effectiveType
        ? conn.downlink
          ? t("{type} · 约 {downlink} Mbps", {
              type: conn.effectiveType,
              downlink: conn.downlink,
            })
          : conn.effectiveType
        : t("不可用（此浏览器未提供）"),
      tone: conn?.effectiveType ? "dim" : "warn",
    });

    let configured = false;
    let infoFailed = false;
    let wsUrl = "";
    try {
      const info = await api.livekitDiagInfo({});
      configured = info.configured;
      wsUrl = info.ws_url;
    } catch {
      // The diag-info read itself failed (network): that is NOT
      // "not configured" — report it as its own state so the user
      // is not sent to an admin for a network problem.
      infoFailed = true;
    }
    if (runId !== runIdRef.current) return;
    out.push({
      label: t("通话服务配置"),
      value: configured
        ? t("已就绪")
        : infoFailed
          ? t("读取失败（网络异常），请检查网络后重新检测")
          : t("未就绪（请联系管理员配置）"),
      tone: configured ? "ok" : "bad",
    });

    if (configured && wsUrl) {
      const host = wsUrl.replace(/^wss?:\/\//i, "").replace(/\/.*$/, "");
      const httpBase = wsUrl.replace(/^wss:/i, "https:").replace(/\/+$/, "");
      // 5 timed probes: latency from the successes, loss from the
      // failure share. A 401/403 still proves reachability — the
      // server answered; only a rejected fetch counts as a loss.
      const times: number[] = [];
      let failures = 0;
      let refused = false;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        try {
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 6000);
          const res = await fetch(`${httpBase}/settings/regions`, {
            signal: ctl.signal,
            cache: "no-store",
          });
          clearTimeout(timer);
          times.push(performance.now() - t0);
          if (res.status === 401 || res.status === 403) refused = true;
        } catch {
          failures += 1;
        }
        if (runId !== runIdRef.current) return;
      }
      const lossPct = Math.round((failures / 5) * 100);
      if (times.length > 0) {
        const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
        out.push({
          label: t("到通话服务器延迟（{host}）", { host }),
          value: t("平均 {avg} ms", { avg }),
          tone: avg <= 250 ? "ok" : avg <= 600 ? "warn" : "bad",
        });
      } else {
        out.push({
          label: t("到通话服务器延迟（{host}）", { host }),
          value: t("测不到（请求全部失败）"),
          tone: "bad",
        });
      }
      out.push({
        label: t("丢包（请求失败率）"),
        value: t("{lossPct}%（5 次探测失败 {failures} 次）", { lossPct, failures }),
        tone: lossPct === 0 ? "ok" : lossPct <= 40 ? "warn" : "bad",
      });
      out.push({
        label: t("代理 / VPN 状态"),
        value:
          failures === 5
            ? t("疑似被拦截：浏览器在线但请求到不了服务器，常见原因是代理 / VPN 或网络限制（网页无法直接检测代理开关，这是根据可达性推断）")
            : refused
              ? t("服务器可达（返回了鉴权响应）；是否经过代理无法从网页直接检测")
              : t("服务器可达，未发现拦截迹象；是否经过代理无法从网页直接检测"),
        tone: failures === 5 ? "bad" : "dim",
      });
      if (failures === 5) {
        tips.push(t("关闭代理 / VPN 后重新检测（这是目前最常见的原因）"));
        tips.push(t("换一个 Wi-Fi，或切到手机流量再试"));
        tips.push(t("把诊断报告复制下来发给管理员，里面有完整的探测结果"));
      } else if (failures > 0 || (times.length && times.reduce((a, b) => a + b, 0) / times.length > 600)) {
        tips.push(t("网络不稳定：靠近路由器、关掉占带宽的下载，或切到 4G/5G 再打"));
        tips.push(t("通话时尽量避开多人共用的拥挤 Wi-Fi"));
      } else {
        tips.push(t("网络探测正常。如果通话仍失败，多半不是网络问题，把报告发给管理员排查服务配置"));
      }
    } else if (infoFailed) {
      tips.push(t("连诊断信息都读不到，先检查设备网络，再点「重新检测」"));
    } else {
      tips.push(t("通话服务还没配置好，这不是你网络的问题，请联系管理员"));
    }
    if (!online) tips.unshift(t("先恢复设备联网，再重新检测"));

    const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
    const text = [
      t("越聊网络诊断报告（{stamp}）", { stamp }),
      ...out.map((r) => `${r.label}：${r.value}`),
      tips.length ? t("建议：{tips}", { tips: tips.join("；") }) : "",
    ]
      .filter(Boolean)
      .join("\n");
    setRows(out);
    setAdvice(tips);
    setReport(text);
    setRunning(false);
  }, []);

  useEffect(() => {
    if (autoRun) void run();
  }, [autoRun, run]);

  const ink = onDark ? "text-white" : "text-[var(--text)]";
  const dim = onDark ? "text-white/65" : "text-[var(--dim)]";
  const toneColor = (t: DiagRow["tone"]) =>
    t === "ok"
      ? "text-[var(--green)]"
      : t === "warn"
        ? "text-[var(--orange)]"
        : t === "bad"
          ? "text-[var(--red)]"
          : dim;

  return (
    <div>
      {rows === null && !running ? (
        <p className={`text-sm leading-relaxed ${dim}`}>
          {t("一键检测这台设备到通话服务器的延迟、丢包与可达性，生成可复制的报告。")}
        </p>
      ) : null}
      {running && rows === null ? (
        <p className={`flex items-center gap-2 text-sm ${dim}`}>
          <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
          {t("正在探测通话服务器（5 次）…")}
        </p>
      ) : null}
      {rows ? (
        <ul className="flex flex-col gap-2.5">
          {rows.map((r) => (
            <li key={r.label} className="flex items-start gap-2.5">
              <span className={`mt-0.5 shrink-0 ${toneColor(r.tone)}`}>
                {r.tone === "bad" ? I.alert(16) : r.tone === "warn" ? I.alert(16) : I.check(16)}
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-sm font-medium ${ink}`}>{r.label}</span>
                <span className={`block text-sm leading-relaxed ${dim}`}>{r.value}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {advice.length ? (
        <div className="mt-4">
          <p className={`text-sm font-semibold ${ink}`}>{t("建议")}</p>
          <ul className={`vt-read mt-1.5 list-disc pl-5 text-sm ${dim}`}>
            {advice.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="mt-4 flex gap-2.5 pb-2">
        <button
          type="button"
          disabled={running}
          onClick={() => {
            vibrate(6);
            void run();
          }}
          className={`lg-press flex-1 rounded-2xl py-3 text-base font-semibold disabled:opacity-40 ${
            onDark
              ? "bg-white text-black"
              : "btn-gloss"
          }`}
        >
          {running ? t("检测中…") : rows ? t("重新检测") : t("开始检测")}
        </button>
        {report ? (
          <button
            type="button"
            onClick={async () => {
              if (await copyText(report)) {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }
            }}
            className={`lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl py-3 text-base font-semibold ${
              onDark
                ? "bg-white/15 text-white"
                : "border border-[var(--card-border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
            style={onDark ? undefined : { borderWidth: "0.5px" }}
          >
            {copied ? I.check(17) : I.copy(17)}
            {copied ? t("已复制") : t("复制报告")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
