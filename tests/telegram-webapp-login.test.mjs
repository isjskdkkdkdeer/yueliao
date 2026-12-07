/* Telegram Mini App login entry + timeout, client side.
   Covers the 2026-12-07 spinner: inside Telegram with no
   initData (link opened in the in-app browser, not the bot
   menu) the tap must be blocked with wording instead of
   falling through to the OIDC authorize page, and a hung
   Mini App exchange must time out instead of spinning.

   The client is TypeScript with extensionless relative
   imports, which plain node cannot import — so this test
   bundles client/src/telegram.ts with the repo's own esbuild
   (a Vite devDependency, installed by `npm run install:all`)
   into a temp dir and imports the bundle. No new framework. */

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(join(tmpdir(), "yl-tg-login-test-"));
const bundle = join(outDir, "telegram.mjs");
// Bundle a generated entry: telegram.ts plus the shared
// QueryClient, so the test can clear it at the end — a
// successful login writes ["settings"] into that cache, and
// the cache's gc timer would otherwise keep the test process
// alive for minutes after the tests pass.
writeFileSync(
  join(outDir, "entry.ts"),
  [
    `export * from ${JSON.stringify(join(repoRoot, "client", "src", "telegram.ts"))};`,
    `export { spaceQueryClient } from ${JSON.stringify(join(repoRoot, "client", "src", "rpc.ts"))};`,
    "",
  ].join("\n"),
);
execFileSync(join(repoRoot, "client", "node_modules", ".bin", "esbuild"), [
  join(outDir, "entry.ts"),
  "--bundle",
  "--format=esm",
  "--platform=node",
  `--outfile=${bundle}`,
], { stdio: "pipe" });
after(() => {
  tg.spaceQueryClient.clear();
  rmSync(outDir, { recursive: true, force: true });
});

// window + storage stubs: telegram.ts only touches window at
// call time, and session.ts clears a legacy localStorage key.
globalThis.window = {
  Telegram: { WebApp: { initData: "" } },
  location: { origin: "https://yueliao.eu.cc" },
  localStorage: { removeItem() {}, getItem: () => null, setItem() {} },
};
globalThis.localStorage = globalThis.window.localStorage;

const tg = await import(bundle);

test("Telegram WebView without initData is blocked, not OIDC", () => {
  assert.deepEqual(tg.decideTelegramLoginEntry(null, true), {
    kind: "blocked-no-init-data",
  });
});

test("signed initData wins over the WebView block", () => {
  assert.deepEqual(
    tg.decideTelegramLoginEntry("auth_date=1&hash=x", true),
    { kind: "mini-app", initData: "auth_date=1&hash=x" },
  );
});

test("plain browser without initData still goes OIDC", () => {
  assert.deepEqual(tg.decideTelegramLoginEntry(null, false), {
    kind: "oidc",
  });
});

test("isTelegramWebApp follows window.Telegram.WebApp", () => {
  assert.equal(tg.isTelegramWebApp(), true);
  assert.equal(tg.readTelegramMiniAppInitData(), null);
  globalThis.window.Telegram = undefined;
  assert.equal(tg.isTelegramWebApp(), false);
  assert.equal(tg.readTelegramMiniAppInitData(), null);
  globalThis.window.Telegram = { WebApp: { initData: "" } };
  globalThis.window.Telegram.WebApp.initData = "auth_date=1&hash=x";
  assert.equal(tg.isTelegramWebApp(), true);
  assert.equal(tg.readTelegramMiniAppInitData(), "auth_date=1&hash=x");
  globalThis.window.Telegram.WebApp.initData = "";
});

test("mini-app login times out on a hung request and can be retried", async () => {
  // A hung fetch that honours the abort signal, like the real one.
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return; // never resolves
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      });
    });
  // AbortSignal.timeout's internal timer is unref'd: it does not
  // keep the event loop alive. On Node 22 the loop drains before
  // the 50ms abort fires and the runner cancels the test. Hold the
  // loop open with a ref'd timer while we wait for the timeout.
  const keepAlive = setTimeout(() => {}, 5000);
  const started = Date.now();
  try {
    await assert.rejects(
      tg.loginWithTelegramMiniApp("auth_date=1&hash=x", { timeoutMs: 50 }),
      (e) => tg.isTelegramMiniAppLoginTimeout(e),
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(
    Date.now() - started < 5000,
    "timeout fired promptly instead of hanging",
  );
  // Retried after the timeout, the same call succeeds: the
  // button going back to tappable is not a dead end.
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      data: { session_token: "tok-1", settings: {} },
    }),
  });
  const res = await tg.loginWithTelegramMiniApp("auth_date=1&hash=x", {
    timeoutMs: 5000,
  });
  assert.equal(res.session_token, "tok-1");
});
