import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { t } from "./i18n";
import { I, copyText, vibrate } from "./ui";
import { callProbeEndpoint, probeCallService, type RtcProbeResult } from "./rtc-probe";

/* Best-effort HTTP diagnostic. It never infers WebRTC loss or VPN status. */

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
  const runRef = useRef<AbortController | null>(null);

  const run = useCallback(async () => {
    runRef.current?.abort();
    const check = new AbortController();
    runRef.current = check;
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
    const infoTimeout = setTimeout(() => check.abort(), 6000);
    try {
      const info = await api.livekitDiagInfo({}, { signal: check.signal });
      configured = info.configured;
      wsUrl = info.ws_url;
    } catch {
      // The diag-info read itself failed (network): that is NOT
      // "not configured" — report it as its own state so the user
      // is not sent to an admin for a network problem.
      infoFailed = true;
    } finally {
      clearTimeout(infoTimeout);
    }
    if (runRef.current !== check) return;
    out.push({
      label: t("通话服务配置"),
      value: configured
        ? t("已就绪")
        : infoFailed
          ? t("读取失败（网络异常），请检查网络后重新检测")
          : t("未就绪（请联系管理员配置）"),
      tone: configured ? "ok" : "bad",
    });

    const endpoint = configured ? callProbeEndpoint(wsUrl) : null;
    if (endpoint) {
      const probes: RtcProbeResult[] = [];
      for (let i = 0; i < 3; i++) {
        probes.push(await probeCallService(endpoint, check.signal, 3000));
        if (runRef.current !== check) return;
      }
      const responses = probes.filter((probe) => probe.kind === "response");
      const count = responses.length;
      const elapsed = count ? Math.round(responses.reduce((sum, response) => sum + response.ms, 0) / count) : 0;
      const statuses = [...new Set(responses.map((response) => response.status))].join(" / ");
      const hasError = responses.some((response) => response.status < 200 || response.status >= 300);
      out.push({
        label: t("通话服务 HTTP 探测"),
        value: count
          ? t("{host}：{count}/3 次有响应，平均 {ms} ms（HTTP {status}）",
              { host: endpoint.host, count, ms: elapsed, status: statuses })
          : t("没有可读取的 HTTP 响应；可能是跨域规则、超时或网络问题"),
        tone: count === 3 && !hasError && elapsed < 600 ? "ok" : "warn",
      });
      out.push({
        label: t("实际通话质量"),
        value: t("未测试：这个检测不能测出实时通话延迟、丢包或代理状态"),
        tone: "dim",
      });
      if (count === 0) tips.push(t("可继续尝试拨打；若持续失败，换网络或把诊断报告发给管理员"));
      else if (hasError) tips.push(t("HTTP 有响应不代表通话已接通；若无法拨打，请把报告发给管理员"));
      else if (count < 3 || elapsed > 600) {
        tips.push(t("HTTP 响应偏慢或不稳定，可换网络重测；通话质量以实际连接为准"));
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
    return () => {
      runRef.current?.abort();
      runRef.current = null;
    };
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
          {t("检查浏览器与通话服务的 HTTP 通信，生成可复制的报告。")}
        </p>
      ) : null}
      {running && rows === null ? (
        <p className={`flex items-center gap-2 text-sm ${dim}`}>
          <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
          {t("正在探测通话服务器（最多 3 次）…")}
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
