/* Telegram Mini App initData verification vectors.
   Runs after `npm run build --prefix server` (imports the built
   module, like the other tests in this directory). The fixtures
   are computed here with node:crypto directly — an independent
   implementation of the same documented algorithm — so the test
   checks the module against the spec, not against itself. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  MiniAppError,
  MINI_APP_INIT_DATA_MAX_AGE_SEC,
  verifyInitData,
} from "../server/dist/telegram-miniapp.js";

const BOT_TOKEN = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11";
const NOW = 1796625600; // 2026-12-07 12:00:00 +07, pinned for the vectors.

/* Builds a signed initData string the way Telegram does: the
   data-check-string is the sorted `key=value` pairs (except
   hash) joined with "\n"; the secret is HMAC-SHA-256 with the
   constant "WebAppData" as key and the bot token as message. */
function signInitData(fields) {
  const pairs = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const hash = createHmac("sha256", secret).update(pairs).digest("hex");
  const params = new URLSearchParams({ ...fields, hash });
  return params.toString();
}

function baseFields(overrides = {}) {
  return {
    auth_date: String(NOW),
    user: JSON.stringify({
      id: 123456789,
      first_name: "Ha",
      last_name: "Liang",
      username: "ha_test",
      photo_url: "https://example.test/p.jpg",
    }),
    ...overrides,
  };
}

test("valid initData verifies and returns the Telegram user", async () => {
  const user = await verifyInitData(signInitData(baseFields()), BOT_TOKEN, {
    nowSec: NOW,
  });
  assert.equal(user.id, "123456789");
  assert.equal(user.firstName, "Ha");
  assert.equal(user.lastName, "Liang");
  assert.equal(user.username, "ha_test");
  assert.equal(user.photoUrl, "https://example.test/p.jpg");
  assert.equal(user.authDate, NOW);
});

test("tampered user id fails the signature", async () => {
  const signed = signInitData(baseFields());
  const tampered = signed.replace("123456789", "999999999");
  await assert.rejects(
    verifyInitData(tampered, BOT_TOKEN, { nowSec: NOW }),
    (e) => e instanceof MiniAppError && e.code === "bad_signature",
  );
});

test("tampered hash fails the signature", async () => {
  const signed = signInitData(baseFields());
  const tampered = signed.replace(/hash=[0-9a-f]+/, `hash=${"0".repeat(64)}`);
  await assert.rejects(
    verifyInitData(tampered, BOT_TOKEN, { nowSec: NOW }),
    (e) => e instanceof MiniAppError && e.code === "bad_signature",
  );
});

test("wrong bot token fails the signature", async () => {
  await assert.rejects(
    verifyInitData(signInitData(baseFields()), "999999:WRONGTOKEN", {
      nowSec: NOW,
    }),
    (e) => e instanceof MiniAppError && e.code === "bad_signature",
  );
});

test("missing hash is malformed", async () => {
  const params = new URLSearchParams(baseFields());
  await assert.rejects(
    verifyInitData(params.toString(), BOT_TOKEN, { nowSec: NOW }),
    (e) => e instanceof MiniAppError && e.code === "malformed",
  );
});

test("missing user is malformed", async () => {
  const fields = baseFields();
  delete fields.user;
  await assert.rejects(
    verifyInitData(signInitData(fields), BOT_TOKEN, { nowSec: NOW }),
    (e) => e instanceof MiniAppError && e.code === "malformed",
  );
});

test("stale auth_date is expired", async () => {
  const stale = NOW - MINI_APP_INIT_DATA_MAX_AGE_SEC - 1;
  await assert.rejects(
    verifyInitData(signInitData(baseFields({ auth_date: String(stale) })), BOT_TOKEN, {
      nowSec: NOW,
    }),
    (e) => e instanceof MiniAppError && e.code === "expired",
  );
});

test("auth_date just inside the window still verifies", async () => {
  const fresh = NOW - MINI_APP_INIT_DATA_MAX_AGE_SEC + 60;
  const user = await verifyInitData(
    signInitData(baseFields({ auth_date: String(fresh) })),
    BOT_TOKEN,
    { nowSec: NOW },
  );
  assert.equal(user.id, "123456789");
});

test("auth_date from the future is expired", async () => {
  const future = NOW + 3600;
  await assert.rejects(
    verifyInitData(signInitData(baseFields({ auth_date: String(future) })), BOT_TOKEN, {
      nowSec: NOW,
    }),
    (e) => e instanceof MiniAppError && e.code === "expired",
  );
});
