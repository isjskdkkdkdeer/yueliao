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
