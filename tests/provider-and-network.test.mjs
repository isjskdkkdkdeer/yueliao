import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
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

test("no-key known phrase translates; unknown input is explicitly unavailable", async () => {
  globalThis.fetch = () => { throw new Error("must not use a provider"); };
  const client = createInferenceClient();
  assert.deepEqual(await client.complete("Chinese to Vietnamese: 你好", { schema }), { translation: "Xin chào" });
  assert.deepEqual(await client.complete("Translate from Vietnamese to Chinese: Xin chào", { schema }), { translation: "你好" });
  await assert.rejects(client.complete("Chinese to Vietnamese: 一条新句子", { schema }), /本地短语库没有/);
  await assert.rejects(client.complete("Chinese to Vietnamese: Xin chào", { schema }), /本地短语库没有/);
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

test("configured OpenRouter failure never sends chat text to Gemini or GLM", async () => {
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
      throw new Error("unexpected fallback");
    },
  };
  await assert.rejects(
    Actions.translateFast.handler(ctx, { text: sample.text, from: "zh", to: "vi", record: false }),
    /OpenRouter 免费额度/,
  );
  assert.equal(activeAccount, true);
  assert.deepEqual(calls, ["translationConfig", "openrouterTranslate"]);
});


const zai = await import("../server/dist/zai.js");
const oldZaiKey = process.env.ZAI_API_KEY;
beforeEach(() => { delete process.env.ZAI_API_KEY; });
afterEach(() => {
  if (oldZaiKey === undefined) delete process.env.ZAI_API_KEY;
  else process.env.ZAI_API_KEY = oldZaiKey;
});

test("Z.AI pins international endpoint and free model with thinking disabled", async () => {
  process.env.ZAI_API_KEY = "local-fixture-key";
  globalThis.fetch = async (url, config) => {
    assert.equal(url, "https://api.z.ai/api/paas/v4/chat/completions");
    assert.equal(config.headers.Authorization, "Bearer local-fixture-key");
    const payload = JSON.parse(config.body);
    assert.equal(payload.model, "glm-4.7-flash");
    assert.deepEqual(payload.thinking, { type: "disabled" });
    assert.equal(payload.messages.at(-1).content, sample.text);
    return Response.json({ choices: [{ message: { content: "Bạn đang làm gì?" } }] });
  };
  assert.equal((await zai.zaiTranslate(sample)).translation, "Bạn đang làm gì?");
});

test("Z.AI rejects provider secrets and truncated results from the UI contract", async () => {
  process.env.ZAI_API_KEY = "local-fixture-key";
  globalThis.fetch = async () => new Response("private error", { status: 401 });
  assert.equal((await zai.zaiTranslate(sample)).error, zai.ZAI_ERRORS.auth);
  globalThis.fetch = async () => Response.json({
    choices: [{ finish_reason: "length", message: { content: "incomplete" } }],
  });
  assert.equal((await zai.zaiTranslate(sample)).ok, false);
});

test("OpenRouter 429 switches to Z.AI, cooldown skips it, auth errors do not fall back", async () => {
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
        openrouter_configured: true, openrouter_cooling: cooling, zai_configured: true, gemini_configured: true,
      };
      if (contract.name === "openrouterTranslate") return { ok: false, configured: true, translation: "", error: upstream };
      if (contract.name === "zaiTranslate") return { ok: true, configured: true, translation: "Bạn đang làm gì?", error: "" };
      throw new Error("unexpected provider");
    },
  };
  const input = { text: sample.text, from: "zh", to: "vi", record: false };
  assert.deepEqual(await Actions.translateFast.handler(ctx, input), { translation: "Bạn đang làm gì?" });
  assert.deepEqual(calls.splice(0), ["translationConfig", "openrouterTranslate", "zaiTranslate"]);
  cooling = true;
  await Actions.translateFast.handler(ctx, input);
  assert.deepEqual(calls.splice(0), ["translationConfig", "zaiTranslate"]);
  cooling = false;
  upstream = or.OPENROUTER_ERRORS.auth;
  await assert.rejects(Actions.translateFast.handler(ctx, input), /密钥未获授权/);
  assert.deepEqual(calls, ["translationConfig", "openrouterTranslate"]);
});
