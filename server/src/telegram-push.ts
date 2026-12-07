/* Telegram bot push: when a chat message is stored, the server sends
   the recipient a Telegram message through YueLiao's bot (their phone
   shows a Telegram notification). The recipient's Telegram user id IS
   the bot chat id for a 1:1 chat, and it is already stored on the
   account row (accounts.telegram_id) by the Telegram logins — no new
   column, and the id is never sent to any frontend user.

   Best-effort by design: sendTelegramPush never throws, and the
   message-send action logs a failed push and keeps the chat message.
   A recipient with no Telegram login has no telegram id and is
   silently skipped — no push, no error, no pretending. */

function snippet(text: string, max = 200): string {
  const t = text.trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/* Push body: who sent it + the original (+ the translation when one
   is already attached). Written in the recipient's language when
   known (vi), Chinese otherwise — the message itself is the payload,
   the wrapper just names the sender. */
export function buildPushText(args: {
  senderName: string;
  original: string;
  translation?: string;
  lang?: "zh" | "vi";
}): string {
  const lang = args.lang === "vi" ? "vi" : "zh";
  const name = args.senderName.trim() || (lang === "vi" ? "Một người bạn" : "一位好友");
  const original = snippet(args.original);
  const head = lang === "vi" ? `${name} đã gửi một tin nhắn:` : `${name} 发来一条消息：`;
  let text = `${head}\n${original}`;
  const translation = args.translation?.trim();
  if (translation && translation !== args.original.trim()) {
    text += `\n${lang === "vi" ? "Bản dịch:" : "译文："}${snippet(translation)}`;
  }
  return text;
}

export function buildPushButtonLabel(lang: "zh" | "vi"): string {
  return lang === "vi" ? "Mở YueLiao để xem" : "打开越聊查看";
}

export type TelegramPushResult = { ok: boolean; error?: string };

/* One Telegram Bot API sendMessage. Never throws: no token, network
   failure, timeout and Telegram-side rejections (bot blocked, chat
   gone) all come back as { ok: false, error }. apiBaseUrl is a test
   override only; production always uses api.telegram.org. */
export async function sendTelegramPush(args: {
  botToken: string;
  chatId: string;
  text: string;
  buttonLabel?: string;
  buttonUrl?: string;
  apiBaseUrl?: string;
}): Promise<TelegramPushResult> {
  const token = args.botToken.trim();
  if (!token) return { ok: false, error: "not_configured" };
  const base = (args.apiBaseUrl ?? "https://api.telegram.org").replace(/\/+$/, "");
  const body: Record<string, unknown> = { chat_id: args.chatId, text: args.text };
  if (args.buttonLabel && args.buttonUrl) {
    body.reply_markup = {
      inline_keyboard: [[{ text: args.buttonLabel, url: args.buttonUrl }]],
    };
  }
  try {
    const res = await fetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return { ok: true };
    let detail = "";
    try {
      const data = (await res.json()) as { description?: unknown };
      if (typeof data.description === "string") detail = data.description;
    } catch {
      /* Telegram error bodies are JSON; a non-JSON body carries no
         extra detail, so the status alone is the error. */
    }
    return { ok: false, error: detail ? `telegram_${res.status}:${detail}` : `telegram_${res.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "push_failed" };
  }
}
