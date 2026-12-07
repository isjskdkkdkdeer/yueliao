/* Telegram bot push for chat messages.
   Runs after `npm run build --prefix server` (imports the built
   module, like the other tests in this directory). The Bot API is
   stubbed by replacing global fetch — no real Telegram call. */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPushButtonLabel,
  buildPushText,
  sendTelegramPush,
} from "../server/dist/telegram-push.js";

const BOT_TOKEN = "123456:TEST-TOKEN";

test("push text names the sender and carries the original", () => {
  const text = buildPushText({ senderName: "阿明", original: "你好，今天有空吗" });
  assert.equal(text, "阿明 发来一条消息：\n你好，今天有空吗");
});

test("push text appends the translation when one is attached", () => {
  const text = buildPushText({
    senderName: "阿明",
    original: "你好",
    translation: "Xin chào",
  });
  assert.equal(text, "阿明 发来一条消息：\n你好\n译文：Xin chào");
});

test("push text skips the translation line when it equals the original", () => {
  const text = buildPushText({ senderName: "阿明", original: "你好", translation: "你好" });
  assert.equal(text, "阿明 发来一条消息：\n你好");
});

test("push text truncates a long message instead of pasting it whole", () => {
  const long = "你好".repeat(150);
  const text = buildPushText({ senderName: "阿明", original: long });
  assert.ok(text.endsWith("…"));
  assert.ok(text.length < long.length);
});

test("push text and button use Vietnamese when the recipient reads Vietnamese", () => {
  const text = buildPushText({ senderName: "Minh", original: "Xin chào", lang: "vi" });
  assert.equal(text, "Minh đã gửi một tin nhắn:\nXin chào");
  assert.equal(buildPushButtonLabel("vi"), "Mở YueLiao để xem");
  assert.equal(buildPushButtonLabel("zh"), "打开越聊查看");
});

/* Runs sendTelegramPush with a stubbed fetch and returns the
   recorded request plus the result. */
async function runPush(stub, args) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return stub();
  };
  try {
    const result = await sendTelegramPush({
      botToken: BOT_TOKEN,
      chatId: "987654321",
      text: "阿明 发来一条消息：\n你好",
      buttonLabel: "打开越聊查看",
      buttonUrl: "https://yueliao.eu.cc/",
      ...args,
    });
    return { calls, result };
  } finally {
    globalThis.fetch = realFetch;
  }
}

function jsonResponse(ok, status, body) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

test("push posts to the Bot API with chat id, text and a back-to-chat button", async () => {
  const { calls, result } = await runPush(() =>
    jsonResponse(true, 200, { ok: true, result: { message_id: 1 } }),
  );
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`);
  assert.equal(calls[0].init.method, "POST");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.chat_id, "987654321");
  assert.equal(body.text, "阿明 发来一条消息：\n你好");
  assert.equal(body.reply_markup.inline_keyboard[0][0].text, "打开越聊查看");
  assert.equal(body.reply_markup.inline_keyboard[0][0].url, "https://yueliao.eu.cc/");
});

test("push without a button sends no keyboard", async () => {
  const { calls, result } = await runPush(
    () => jsonResponse(true, 200, { ok: true }),
    { buttonLabel: undefined, buttonUrl: undefined },
  );
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(calls[0].init.body).reply_markup, undefined);
});

test("a blocked bot is a returned error, not a throw", async () => {
  const { calls, result } = await runPush(() =>
    jsonResponse(false, 403, { ok: false, description: "Forbidden: bot was blocked by the user" }),
  );
  assert.equal(calls.length, 1);
  assert.equal(result.ok, false);
  assert.match(result.error, /telegram_403/);
  assert.match(result.error, /blocked by the user/);
});

test("a network failure is a returned error, not a throw", async () => {
  const { result } = await runPush(() => {
    throw new Error("fetch failed");
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /fetch failed/);
});

test("no bot token means not_configured and no fetch at all", async () => {
  const { calls, result } = await runPush(
    () => jsonResponse(true, 200, { ok: true }),
    { botToken: "  " },
  );
  assert.equal(calls.length, 0);
  assert.equal(result.ok, false);
  assert.equal(result.error, "not_configured");
});
