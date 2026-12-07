import { useEffect, useState } from "react";
import { getSessionToken } from "./session";

const words = {
  zh: { title: "Telegram 提醒", detail: "新消息、好友申请、语音和视频来电。提醒不包含聊天原文。", start: "开启 Telegram 提醒", disable: "关闭提醒", go: "打开机器人，点击「开始」", code: "机器人发来的绑定码", confirm: "确认绑定", enabled: "已开启", error: "操作没成功，请重试。", invalid: "绑定码不正确或已过期。", linked: "该 Telegram 已绑定其他账号，请先在原账号关闭提醒。", unavailable: "提醒暂不可用。" },
  vi: { title: "Thông báo Telegram", detail: "Tin nhắn mới, lời mời kết bạn, cuộc gọi thoại và video. Thông báo không kèm nội dung tin nhắn.", start: "Bật thông báo Telegram", disable: "Tắt thông báo", go: "Mở bot rồi nhấn Bắt đầu", code: "Mã liên kết từ bot", confirm: "Xác nhận liên kết", enabled: "Đã bật", error: "Chưa thực hiện được. Vui lòng thử lại.", invalid: "Mã không đúng hoặc đã hết hạn.", linked: "Telegram đã liên kết với tài khoản khác. Hãy tắt thông báo trên tài khoản đó trước.", unavailable: "Tạm thời chưa có thông báo." },
};
export function TelegramAlerts({ language }: { language: string }) {
  const locale = language === "vi" ? "vi" : "zh", t = words[locale];
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function call(op: string, code?: string, signal?: AbortSignal) {
    const token = getSessionToken();
    const res = await fetch("/api/telegram-alerts", {
      method: "POST", credentials: "same-origin", signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ op, code, language: locale }),
    });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json() as { enabled?: boolean; url?: string };
  }
  useEffect(() => {
    const c = new AbortController();
    void call("status", undefined, c.signal)
      .then(data => setEnabled(data.enabled === true))
      .catch(() => { if (!c.signal.aborted) setEnabled(null); });
    return () => c.abort();
  }, [locale]);

  async function handle(op: string) {
    setBusy(true); setError("");
    try {
      const data = await call(op, code);
      if (op === "start" && data.url && /^https:\/\/t\.me\/[a-z0-9_]+\?start=yl_[a-f0-9]{40}$/i.test(data.url)) setUrl(data.url);
      else if (typeof data.enabled === "boolean") {
        setEnabled(data.enabled); setUrl(""); setCode("");
      } else setError(t.error);
    } catch (e) {
      const status = e instanceof Error ? e.message : "";
      setError(status === "400" && op === "confirm" ? t.invalid : status === "409" && op === "confirm" ? t.linked : t.error);
    } finally { setBusy(false); }
  }
  if (enabled === null) return null;
  const button = "rounded-lg px-3 py-2 font-semibold disabled:opacity-50";
  return <div className="space-y-2 px-4 py-3">
    <p className="font-semibold">{t.title}{enabled ? " · " + t.enabled : ""}</p>
    <p className="text-sm">{t.detail}</p>
    {!url && <button type="button" className={button} disabled={busy} onClick={() => void handle(enabled ? "disable" : "start")}>{enabled ? t.disable : t.start}</button>}
    {url && <div className="space-y-2">
      <a className="inline-block py-2 underline" href={url} target="_blank" rel="noopener noreferrer">{t.go}</a>
      <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); void handle("confirm"); }}>
        <input aria-label={t.code} placeholder={t.code} className="min-w-0 grow rounded-lg border px-3 py-2" autoComplete="one-time-code"
          value={code} maxLength={8} onChange={e => setCode(e.target.value.trim().toUpperCase())} />
        <button className={button} disabled={busy || !/^[A-F0-9]{8}$/.test(code)} type="submit">{t.confirm}</button>
      </form>
      <button type="button" className={button} disabled={busy} onClick={() => { setCode(""); void handle("start"); }}>{t.start}</button>
    </div>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </div>;
}
