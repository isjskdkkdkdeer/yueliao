import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { createInferenceClient } from "../server/dist/inference.js";
import { generateGemini, probeGeminiModel } from "../server/dist/gemini.js";
import { callProbeEndpoint, probeCallService } from "../client/src/rtc-probe.ts";
import { z } from "../server/dist/sdk.js";

const envNames = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_MODEL"];
const initial = new Map(envNames.map(name => [name, process.env[name]]));
const fetchBefore = globalThis.fetch;
beforeEach(() => {
  for (const name of envNames) delete process.env[name];
});
afterEach(() => {
  for (const [name, value] of initial) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  globalThis.fetch = fetchBefore;
});
const schema = z.object({ translation: z.string() });

test("no-key translation is explicitly unavailable (no local phrasebook)", async () => {
  globalThis.fetch = () => { throw new Error("must not use a provider"); };
  const client = createInferenceClient();
  await assert.rejects(client.complete("Chinese to Vietnamese: 你好", { schema }), /没有演示回退/);
  await assert.rejects(client.complete("Translate from Vietnamese to Chinese: Xin chào", { schema }), /没有演示回退/);
  await assert.rejects(client.complete("Chinese to Vietnamese: 一条新句子", { schema }), /没有演示回退/);
  await assert.rejects(client.complete("Chinese to Vietnamese: Xin chào", { schema }), /没有演示回退/);
});

test("selected Gemini model processes a fixed synthetic diagnostic once per model/key", async () => {
  process.env.GEMINI_API_KEY = "local-test-key-1";
  process.env.GEMINI_MODEL = "models/local-test-model";
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return Response.json({ candidates: [{ content: { parts: [{ text: "Xin chào!" }] } }] });
  };
  assert.deepEqual(await Promise.all([probeGeminiModel(), probeGeminiModel(), probeGeminiModel()]), [true, true, true]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/models\/local-test-model:generateContent$/);
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(JSON.parse(calls[0].opts.body).contents[0].parts[0].text, "Chinese to Vietnamese: 你好");
  process.env.GEMINI_MODEL = "different-test-model";
  assert.equal(await probeGeminiModel(), true);
  assert.equal(calls.length, 2);
});

test("Gemini ignores thought parts and never returns provider error bodies", async () => {
  process.env.GEMINI_API_KEY = "local-test-key";
  globalThis.fetch = async () => Response.json({
    candidates: [{ content: { parts: [{ thought: true, text: "internal" }, { text: "Cảm ơn" }] } }],
  });
  assert.equal(await generateGemini({ prompt: "谢谢", timeoutMs: 500 }), "Cảm ơn");
  globalThis.fetch = async () => new Response("DO NOT DISPLAY THIS BODY", { status: 429 });
  await assert.rejects(generateGemini({ prompt: "不要泄露原句", timeoutMs: 500 }), err =>
    /429/.test(err.message) && !/不要泄露原句|DO NOT DISPLAY/.test(err.message));
});

test("network advice avoids uncertain claims: 403 is a response, CORS/network failures are unknown", async () => {
  const endpoint = callProbeEndpoint("wss://call.test/path?ignored=value");
  assert.equal(endpoint.href, "https://call.test/settings/regions");
  assert.equal(callProbeEndpoint("ws://call.test"), null);
  assert.equal(callProbeEndpoint("wss://user:pass@call.test"), null);
  const parent = new AbortController();
  globalThis.fetch = async (_, opts) => {
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.mode, "cors");
    return new Response("not allowed", { status: 403 });
  };
  const explicit = await probeCallService(endpoint, parent.signal);
  assert.equal(explicit.kind, "response");
  assert.equal(explicit.status, 403);
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  assert.deepEqual(await probeCallService(endpoint, parent.signal), { kind: "unknown" });
  parent.abort();
  assert.deepEqual(await probeCallService(endpoint, parent.signal), { kind: "canceled" });
});

test("AudioWorklet emits correctly ordered bounded PCM blocks and no local playback", () => {
  const posted = [];
  let Capture;
  runInNewContext(readFileSync(new URL("../client/src/mic-capture.worklet.js", import.meta.url), "utf8"), {
    Float32Array,
    AudioWorkletProcessor: class { port = { postMessage: msg => posted.push(msg) }; },
    registerProcessor: (_name, cls) => { Capture = cls; },
  });
  const capture = new Capture();
  const output = new Float32Array(128);
  for (let i = 0; i < 64; i++) {
    assert.equal(capture.process([[Float32Array.from({ length: 128 }, () => i)]], [[output]]), true);
  }
  assert.deepEqual(posted.map(chunk => chunk.length), [4096, 4096]);
  assert.equal(posted[0][4095], 31);
  assert.equal(posted[1][0], 32);
  assert.equal(output.every(sample => sample === 0), true);
});

const or = await import("../server/dist/openrouter.js");
const { Actions } = await import("../server/dist/actions.js");
const oldRouterKey = process.env.OPENROUTER_API_KEY;
const oldRouterModel = process.env.OPENROUTER_MODEL;
beforeEach(() => {
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_MODEL;
});
afterEach(() => {
  if (oldRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = oldRouterKey;
  if (oldRouterModel === undefined) delete process.env.OPENROUTER_MODEL;
  else process.env.OPENROUTER_MODEL = oldRouterModel;
});

const sample = { text: "你在干什么", from: "zh", to: "vi", hint: "", fast: true };

test("OpenRouter send uses server credential, fixed endpoint and a free model", async () => {
  process.env.OPENROUTER_API_KEY = "fake-for-local-test";
  globalThis.fetch = async (url, config) => {
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(config.headers.Authorization, "Bearer fake-for-local-test");
    const request = JSON.parse(config.body);
    assert.equal(request.model, or.DEFAULT_OPENROUTER_MODEL);
    assert.equal(request.provider.data_collection, "deny");
    assert.equal(request.messages.at(-1).content, sample.text);
    assert.equal(request.stream, false);
    assert.equal(request.models, undefined);
    return Response.json({ choices: [{ message: { content: "Bạn đang làm gì?" } }] });
  };
  assert.deepEqual(await or.openRouterTranslate(sample), {
    ok: true, configured: true, translation: "Bạn đang làm gì?", error: "",
  });
});

test("OpenRouter paid-model overrides cannot issue any request", async () => {
  process.env.OPENROUTER_API_KEY = "fake-for-local-test";
  process.env.OPENROUTER_MODEL = "openai/gpt-4.1-mini";
  let called = false;
  globalThis.fetch = () => { called = true; throw new Error("unexpected external fetch"); };
  assert.equal((await or.openRouterTranslate(sample)).error, or.OPENROUTER_ERRORS.paidModel);
  assert.equal(called, false);
});

test("OpenRouter reports 429, backs off, and conceals provider response strings", async () => {
  process.env.OPENROUTER_API_KEY = "fake-for-local-test-rate";
  globalThis.fetch = async () => Response.json({
    choices: [{ finish_reason: "length", message: { content: "incomplete" } }],
  });
  assert.equal((await or.openRouterTranslate(sample)).ok, false);
  globalThis.fetch = async () => { throw new Error("potentially sensitive transport detail"); };
  assert.equal((await or.openRouterTranslate(sample)).error, or.OPENROUTER_ERRORS.network);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("never show upstream body", { status: 429, headers: { "Retry-After": "30" } });
  };
  const limited = await or.openRouterTranslate(sample);
  assert.equal(limited.error, or.OPENROUTER_ERRORS.rate);
  assert.equal(limited.translation, "");
  assert.equal(or.openRouterCooling(), true);
  assert.equal((await or.openRouterTranslate(sample)).error, or.OPENROUTER_ERRORS.rate);
  assert.equal(calls, 1);
});

test("OpenRouter service diagnostic reuses a synthetic check, not a real chat message", async () => {
  process.env.OPENROUTER_API_KEY = "test-probe-key";
  process.env.OPENROUTER_MODEL = "openrouter/free";
  const observed = [];
  globalThis.fetch = async (_url, config) => {
    observed.push(JSON.parse(config.body));
    return Response.json({ choices: [{ message: { content: "Xin chào" } }] });
  };
  const [one, two] = await Promise.all([or.probeOpenRouter(), or.probeOpenRouter()]);
  assert.equal(one.ok && two.ok, true);
  assert.equal(observed.length, 1);
  assert.equal(observed[0].model, "openrouter/free");
  assert.equal(observed[0].messages.at(-1).content, "你好");
});

test("OpenRouter failure falls back to Gemini when configured", async () => {
  const calls = [];
  let activeAccount = false;
  const date = new Date();
  const db = {
    select: () => ({ from: (table) => ({ where: () => ({
      limit: async () => table.createdAt && Object.keys(table).includes("accountId")
        ? [{ accountId: 1, createdAt: date }] : [{ id: 1 }],
    }) }) }),
  };
  const ctx = {
    db: () => db,
    sessionToken: "a".repeat(64),
    executePrivileged: async (contract) => {
      calls.push(contract.name);
      if (contract.name === "translationConfig") return { openrouter_configured: true, gemini_configured: true, glm_configured: true };
      if (contract.name === "openrouterTranslate") {
        activeAccount = true;
        return { ok: false, configured: true, translation: "", error: or.OPENROUTER_ERRORS.rate };
      }
      if (contract.name === "geminiTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected fallback");
    },
  };
  assert.deepEqual(
    await Actions.translateFast.handler(ctx, { text: sample.text, from: "zh", to: "vi", record: false }),
    { translation: "Bạn đang làm gì?" },
  );
  assert.equal(activeAccount, true);
  assert.deepEqual(calls, ["translationConfig", "openrouterTranslate", "geminiTranslate"]);
});


const mt3 = await import("../server/dist/mt3.js");
const oldMt3Url = process.env.YUELIAO_MT3_URL;
beforeEach(() => { delete process.env.YUELIAO_MT3_URL; });
afterEach(() => {
  if (oldMt3Url === undefined) delete process.env.YUELIAO_MT3_URL;
  else process.env.YUELIAO_MT3_URL = oldMt3Url;
});

test("MT3 translates through the local router and requires its engine header", async () => {
  process.env.YUELIAO_MT3_URL = "http://127.0.0.1:8002";
  globalThis.fetch = async (url, config) => {
    assert.equal(url, "http://127.0.0.1:8002/translate");
    assert.equal(config.method, "POST");
    const payload = JSON.parse(config.body);
    assert.equal(payload.text, sample.text);
    assert.equal(payload.from, "zh");
    assert.equal(payload.to, "vi");
    return new Response(JSON.stringify({ translation: "Bạn đang làm gì?" }), {
      headers: { "x-yueliao-local-engine": "mt3" },
    });
  };
  assert.equal((await mt3.mt3Translate(sample)).translation, "Bạn đang làm gì?");
  // A response without the MT3 engine header is not a usable MT3 result.
  globalThis.fetch = async () => new Response(JSON.stringify({ translation: "Bạn đang làm gì?" }));
  assert.equal((await mt3.mt3Translate(sample)).ok, false);
  // A non-loopback URL never enables the channel.
  process.env.YUELIAO_MT3_URL = "http://203.0.113.10:8002";
  assert.equal((await mt3.mt3Translate(sample)).configured, false);
});

test("MT3 health probe accepts only a loaded mt3 engine", async () => {
  process.env.YUELIAO_MT3_URL = "http://127.0.0.1:8002";
  globalThis.fetch = async (url) => {
    assert.equal(url, "http://127.0.0.1:8002/health");
    return Response.json({ engine: "mt3", ok: true, loaded: true });
  };
  assert.equal((await mt3.probeMt3()).ok, true);
  globalThis.fetch = async () => Response.json({ engine: "mt3", ok: true, loaded: false });
  assert.equal((await mt3.probeMt3()).ok, false);
});

test("MT3 failure falls back to OpenRouter, then Gemini; nothing configured reports honestly", async () => {
  const calls = [];
  const date = new Date();
  const db = {
    select: () => ({ from: (table) => ({ where: () => ({
      limit: async () => Object.keys(table).includes("accountId") ? [{ accountId: 1, createdAt: date }] : [{ id: 1 }],
    }) }) }),
    insert: () => ({ values: async () => {} }),
  };
  const input = { text: sample.text, from: "zh", to: "vi", record: false };
  const makeCtx = (config, handlers) => ({
    db: () => db,
    sessionToken: "a".repeat(64),
    executePrivileged: async (contract) => {
      calls.push(contract.name);
      if (contract.name === "translationConfig") return config;
      return handlers(contract);
    },
  });
  // MT3 serves: it answers first and no cloud channel is called.
  process.env.YUELIAO_MT3_URL = "http://127.0.0.1:8002";
  let ctx = makeCtx(
    { mt3_configured: true, openrouter_configured: true, openrouter_cooling: false, gemini_configured: true },
    (contract) => {
      if (contract.name === "mt3Translate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider");
    },
  );
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls.splice(0), ["translationConfig", "mt3Translate"]);
  // MT3 down, OpenRouter serves.
  globalThis.fetch = async () => { throw new Error("mt3 down"); };
  ctx = makeCtx(
    { mt3_configured: true, openrouter_configured: true, openrouter_cooling: false, gemini_configured: true },
    (contract) => {
      if (contract.name === "mt3Translate") return { ok: false, configured: true, translation: "", error: "MT3 翻译暂时不可用" };
      if (contract.name === "openrouterTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider");
    },
  );
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls.splice(0), ["translationConfig", "mt3Translate", "openrouterTranslate"]);
  // MT3 down, OpenRouter down, Gemini serves.
  ctx = makeCtx(
    { mt3_configured: true, openrouter_configured: true, openrouter_cooling: false, gemini_configured: true },
    (contract) => {
      if (contract.name === "mt3Translate") return { ok: false, configured: true, translation: "", error: "MT3 翻译暂时不可用" };
      if (contract.name === "openrouterTranslate") return { ok: false, configured: true, translation: "", error: or.OPENROUTER_ERRORS.rate };
      if (contract.name === "geminiTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider");
    },
  );
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls.splice(0), ["translationConfig", "mt3Translate", "openrouterTranslate", "geminiTranslate"]);
  // Nothing configured at all: honest error, no provider called.
  delete process.env.YUELIAO_MT3_URL;
  ctx = makeCtx(
    { mt3_configured: false, openrouter_configured: false, openrouter_cooling: false, gemini_configured: false },
    () => { throw new Error("no provider should be called"); },
  );
  await assert.rejects(Actions.translateFast.handler(ctx, input), /没有可用的翻译通道/);
  assert.deepEqual(calls.splice(0), ["translationConfig"]);
});

test("OpenRouter 429 falls back to Gemini, cooldown skips it, auth errors fall back too", async () => {
  const calls = [];
  let cooling = false;
  let upstream = or.OPENROUTER_ERRORS.rate;
  const date = new Date();
  const db = {
    select: () => ({ from: (table) => ({ where: () => ({
      limit: async () => Object.keys(table).includes("accountId") ? [{ accountId: 1, createdAt: date }] : [{ id: 1 }],
    }) }) }),
    insert: () => ({ values: async () => {} }),
  };
  const ctx = {
    db: () => db,
    sessionToken: "a".repeat(64),
    executePrivileged: async (contract) => {
      calls.push(contract.name);
      if (contract.name === "translationConfig") return {
        mt3_configured: false, openrouter_configured: true, openrouter_cooling: cooling, gemini_configured: true,
      };
      if (contract.name === "openrouterTranslate") return { ok: false, configured: true, translation: "", error: upstream };
      if (contract.name === "geminiTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider");
    },
  };
  const input = { text: sample.text, from: "zh", to: "vi", record: false };
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls.splice(0), ["translationConfig", "openrouterTranslate", "geminiTranslate"]);
  cooling = true;
  await Actions.translateFast.handler(ctx, input);
  assert.deepEqual(calls.splice(0), ["translationConfig", "geminiTranslate"]);
  cooling = false;
  upstream = or.OPENROUTER_ERRORS.auth;
  // An auth failure is a failure like any other: the router falls back to Gemini.
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls, ["translationConfig", "openrouterTranslate", "geminiTranslate"]);
});

/* ---- Batch 1 server hardening (2026-12-07): MT3 circuit breaker,
   fallback chain with an expired session, Gemini error strings,
   host whitelist presence, sendEmailCode anti-enumeration. ---- */

test("MT3 circuit breaker skips the router after 3 consecutive failures, then recovers on success", async () => {
  process.env.YUELIAO_MT3_URL = "http://127.0.0.1:8002";
  mt3.resetMt3BreakerForTests();
  try {
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return new Response("down", { status: 500 });
    };
    for (let i = 0; i < 3; i++) assert.equal((await mt3.mt3Translate(sample)).ok, false);
    assert.equal(calls, 3);
    assert.equal(mt3.mt3BreakerState().failures, 3);
    assert.ok(mt3.mt3BreakerState().coolingUntil > Date.now());
    // While cooling, the 4th call never reaches the router.
    assert.equal((await mt3.mt3Translate(sample)).ok, false);
    assert.equal(calls, 3);
    // Below the threshold, one success resets the failure count.
    mt3.resetMt3BreakerForTests();
    globalThis.fetch = async () => { calls++; return new Response("down", { status: 500 }); };
    assert.equal((await mt3.mt3Translate(sample)).ok, false);
    assert.equal((await mt3.mt3Translate(sample)).ok, false);
    assert.equal(mt3.mt3BreakerState().failures, 2);
    globalThis.fetch = async () => new Response(JSON.stringify({ translation: "Bạn đang làm gì?" }), {
      headers: { "x-yueliao-local-engine": "mt3" },
    });
    assert.equal((await mt3.mt3Translate(sample)).ok, true);
    assert.deepEqual(mt3.mt3BreakerState(), { failures: 0, coolingUntil: 0 });
  } finally {
    mt3.resetMt3BreakerForTests();
  }
});

test("fallback still reaches Gemini when the session is expired: OpenRouter is skipped, never throws", async () => {
  const calls = [];
  const date = new Date();
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
    insert: () => ({ values: async () => {} }),
  };
  // No session token at all: the OpenRouter hop must be skipped,
  // and the chain must still reach Gemini.
  const ctx = {
    db: () => db,
    executePrivileged: async (contract) => {
      calls.push(contract.name);
      if (contract.name === "translationConfig") return {
        mt3_configured: true, openrouter_configured: true, openrouter_cooling: false, gemini_configured: true,
      };
      if (contract.name === "mt3Translate") return { ok: false, configured: true, translation: "", error: "MT3 翻译暂时不可用" };
      if (contract.name === "geminiTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider " + contract.name);
    },
  };
  assert.deepEqual(
    await Actions.translateFast.handler(ctx, { text: sample.text, from: "zh", to: "vi", record: false }),
    { translation: "Bạn đang làm gì?" },
  );
  assert.deepEqual(calls, ["translationConfig", "mt3Translate", "geminiTranslate"]);
});

test("Gemini failures keep their distinct static messages (401/429/timeout/empty)", async () => {
  process.env.GEMINI_API_KEY = "local-test-key";
  globalThis.fetch = async () => new Response("no", { status: 401 });
  await assert.rejects(generateGemini({ prompt: "谢谢", timeoutMs: 500 }), (e) => e.message === "Gemini 鉴权失败（401）");
  globalThis.fetch = async () => new Response("no", { status: 429 });
  await assert.rejects(generateGemini({ prompt: "谢谢", timeoutMs: 500 }), (e) => e.message === "Gemini 限流或额度已用尽（429）");
  globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [] }));
  await assert.rejects(generateGemini({ prompt: "谢谢", timeoutMs: 500 }), (e) => e.message === "Gemini 返回空内容");
  globalThis.fetch = async (_url, opts) => {
    await new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    throw new Error("never resolves");
  };
  // AbortSignal.timeout's internal timer is unref'd: it does not
  // keep the event loop alive. On Node 22 the loop drains before
  // the 50ms abort fires and the runner cancels this test — and,
  // because tests in a file run sequentially, every test after it
  // in this file too (that is why the whitelist and sendEmailCode
  // tests were cancelled on CI without ever running). Hold the
  // loop open with a ref'd timer while we wait for the abort.
  const keepAlive = setTimeout(() => {}, 5000);
  try {
    await assert.rejects(generateGemini({ prompt: "谢谢", timeoutMs: 50 }), (e) => e.message === "Gemini 请求超时");
  } finally {
    clearTimeout(keepAlive);
  }
});

/* The host cannot be imported in a test (it starts the server on
   import), so the whitelist is asserted against the built output:
   every Gemini / sendMessage string the router can throw must be
   present in the built host's public map instead of collapsing to
   the generic 500. The smoke test proves the mechanism end to end
   with the daily-cap 429s. */
test("built host whitelists the Gemini and sendMessage error strings", async () => {
  const built = readFileSync(new URL("../server/dist/host.js", import.meta.url), "utf8");
  for (const message of [
    "Gemini 鉴权失败（401）", "Gemini 限流或额度已用尽（429）",
    "Gemini 请求超时", "Gemini 连接失败", "Gemini 返回空内容",
    "没有获得可用译文，请重试",
    "当前无法向此联系人投递，请重新确认好友关系", "消息保存失败，请重试",
    "重试编号冲突，请重新发送",
    "今日翻译用量已达上限，请明天再试", "今日语音识别用量已达上限，请明天再试",
  ]) assert.ok(built.includes(message), `host whitelist is missing: ${message}`);
  assert.ok(built.includes("Gemini 返回"), "host handles the dynamic Gemini status form");
});

test("sendEmailCode never reveals whether an address is registered, and caps each address at 5 codes a day", async () => {
  const { openDb } = await import("../server/dist/db.js");
  const { migrate } = await import("../server/node_modules/drizzle-orm/libsql/migrator.js");
  const { eq } = await import("../server/node_modules/drizzle-orm/index.js");
  const schema = await import("../server/dist/schema.js");
  const dir = await mkdtemp(join(tmpdir(), "yueliao-email-code-"));
  try {
    const db = await openDb(join(dir, "test.sqlite"));
    await migrate(db, { migrationsFolder: new URL("../drizzle/", import.meta.url).pathname });
    const now = Date.now();
    const [alpha] = await db.insert(schema.accounts).values([
      { email: "alpha@example.test", passwordHash: "x", yueliaoId: "123456789", createdAt: new Date(now) },
      { email: "beta@example.test", passwordHash: "x", yueliaoId: "223456789", createdAt: new Date(now) },
    ]).returning();
    const rawToken = "b".repeat(64);
    await db.insert(schema.accountSessions).values({
      tokenHash: createHash("sha256").update(`yl-session:${rawToken}`).digest("hex"),
      accountId: alpha.id,
    });
    const sentMails = [];
    const ctx = {
      db: () => db,
      sessionToken: rawToken,
      invalidateQueries: () => {},
      executePrivileged: async (contract, args) => {
        if (contract.name === "mailStatus") return { configured: true };
        if (contract.name === "sendMail") { sentMails.push(args); return { sent: true }; }
        throw new Error("unexpected privileged " + contract.name);
      },
    };
    const codeRows = async (email) => db.select().from(schema.emailCodes)
      .where(eq(schema.emailCodes.email, email));
    const call = (email, purpose) => Actions.sendEmailCode.handler(ctx, { email, purpose, session_token: rawToken });
    // Register for an existing address: same success shape, no
    // code stored, no mail burned.
    assert.deepEqual(await call("alpha@example.test", "register"), { sent: true, mail_configured: true });
    assert.equal((await codeRows("alpha@example.test")).length, 0);
    assert.equal(sentMails.length, 0);
    // Login for an unknown address: indistinguishable.
    assert.deepEqual(await call("ghost@example.test", "login"), { sent: true, mail_configured: true });
    assert.equal((await codeRows("ghost@example.test")).length, 0);
    assert.equal(sentMails.length, 0);
    // Change to an address another account owns: indistinguishable.
    assert.deepEqual(await call("beta@example.test", "change"), { sent: true, mail_configured: true });
    assert.equal((await codeRows("beta@example.test")).length, 0);
    assert.equal(sentMails.length, 0);
    // A valid register send stores one code and sends one mail.
    assert.deepEqual(await call("fresh@example.test", "register"), { sent: true, mail_configured: true });
    assert.equal((await codeRows("fresh@example.test")).length, 1);
    assert.equal(sentMails.length, 1);
    // A fifth code today is the cap: seed 5 recent rows, then the
    // send is silently skipped with the same uniform reply — no
    // 6th row, no mail (a 429 here would reveal the address got
    // codes today).
    for (let i = 0; i < 4; i++) {
      await db.insert(schema.emailCodes).values({
        email: "capped@example.test", purpose: "register", codeHash: `hash-${i}`, salt: `salt-${i}`,
        expiresAt: new Date(now + 600_000), createdAt: new Date(now - 1000),
      });
    }
    await db.insert(schema.emailCodes).values({
      email: "capped@example.test", purpose: "register", codeHash: "hash-4", salt: "salt-4",
      expiresAt: new Date(now + 600_000), createdAt: new Date(now - 61_000),
    });
    assert.deepEqual(await call("capped@example.test", "register"), { sent: true, mail_configured: true });
    assert.equal((await codeRows("capped@example.test")).length, 5);
    assert.equal(sentMails.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
