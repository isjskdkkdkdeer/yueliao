/* Telegram Mini App initData verification — server side.

   When the app runs inside Telegram, Telegram injects a signed
   query string (`window.Telegram.WebApp.initData`) for the user
   who opened it. This module verifies that signature so the
   server can trust the user id in it — no OIDC redirect, no
   @BotFather callback registration needed. The client only
   forwards the raw initData string; the user id is taken from
   the verified data, never from a client-supplied id.

   Algorithm (Telegram, "Validating data received via the Mini
   App", core.telegram.org/bots/webapps):
   - parse initData as a query string; take out `hash`;
   - sort the remaining `key=value` pairs alphabetically and join
     them with "\n" (the data-check-string; values are the decoded
     originals, e.g. the `user` JSON as Telegram sent it);
   - secret key = HMAC-SHA-256(key "WebAppData", bot token);
   - HMAC-SHA-256(key secret, data-check-string) in hex must equal
     `hash` (constant-time compare);
   - `auth_date` must be fresh (default 24h) and not from the
     future.

   The secret is HMAC("WebAppData", bot token) — NOT SHA-256(bot
   token). The two give different values; the wrong one never
   verifies.

   The verified `user.id` is the Telegram user id — the same id
   the OIDC `sub` claim carries — so a Mini App login and an OIDC
   login bind the same account.

   This module is deliberately free of SDK / host imports — pure
   WebCrypto only — so the exact verification code that runs in
   the privileged handler can also be exercised offline with
   hand-computed vectors (a valid sample, a tampered user id, a
   tampered hash, a stale auth_date). */

import { hexEqual } from "./credentials.js";

export interface TelegramMiniAppUser {
  id: string;
  firstName: string;
  lastName: string;
  username: string;
  photoUrl: string;
  authDate: number;
}

export type MiniAppErrorCode = "malformed" | "bad_signature" | "expired";

export class MiniAppError extends Error {
  code: MiniAppErrorCode;
  constructor(code: MiniAppErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const CLOCK_SKEW_SEC = 60;

/* initData freshness window: a captured initData replays inside
   this window, so it stays short — but a Mini App session that
   just opened is only seconds old. 24h matches Telegram's own
   guidance that auth_date should be checked, not trusted blindly. */
export const MINI_APP_INIT_DATA_MAX_AGE_SEC = 24 * 60 * 60;

function toHex(bytes: Uint8Array): string {
  return [...bytes]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmacSha256(
  key: Uint8Array,
  message: string,
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(message),
  );
  return new Uint8Array(sig);
}

/* Verifies a Mini App initData string against the bot token and
   returns the verified Telegram user. Throws MiniAppError with a
   stable code on every failure — the caller maps codes to
   user-facing wording, never the other way round. `nowSec` is
   injectable so tests can pin time. */
export async function verifyInitData(
  initData: string,
  botToken: string,
  opts?: {
    maxAgeSec?: number;
    /* Seconds since epoch; injectable so tests can pin time. */
    nowSec?: number;
  },
): Promise<TelegramMiniAppUser> {
  if (!initData || !botToken) {
    throw new MiniAppError("malformed", "initData or bot token is empty");
  }
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initData);
  } catch {
    throw new MiniAppError("malformed", "initData is not a query string");
  }
  const hash = params.get("hash");
  if (!hash) {
    throw new MiniAppError("malformed", "initData carries no hash");
  }
  params.delete("hash");
  const pairs: string[] = [];
  params.forEach((value, key) => {
    pairs.push(`${key}=${value}`);
  });
  pairs.sort();
  const dataCheckString = pairs.join("\n");
  // Secret key: HMAC-SHA-256 with the constant "WebAppData" as
  // key and the bot token as message — NOT SHA-256(bot token).
  const secret = await hmacSha256(
    new TextEncoder().encode("WebAppData"),
    botToken,
  );
  const computed = toHex(await hmacSha256(secret, dataCheckString));
  if (!hexEqual(computed, hash.toLowerCase())) {
    throw new MiniAppError(
      "bad_signature",
      "initData signature does not verify",
    );
  }
  const authDateRaw = params.get("auth_date");
  const authDate = authDateRaw !== null ? Number(authDateRaw) : NaN;
  if (!Number.isFinite(authDate)) {
    throw new MiniAppError("malformed", "initData carries no auth_date");
  }
  const now = opts?.nowSec ?? Math.floor(Date.now() / 1000);
  const maxAge = opts?.maxAgeSec ?? MINI_APP_INIT_DATA_MAX_AGE_SEC;
  if (authDate + maxAge < now) {
    throw new MiniAppError("expired", "initData is stale");
  }
  if (authDate - CLOCK_SKEW_SEC > now) {
    throw new MiniAppError(
      "expired",
      "initData auth_date is in the future",
    );
  }
  const userRaw = params.get("user");
  if (!userRaw) {
    throw new MiniAppError("malformed", "initData carries no user");
  }
  let user: unknown;
  try {
    user = JSON.parse(userRaw);
  } catch {
    throw new MiniAppError("malformed", "initData user is not JSON");
  }
  if (typeof user !== "object" || user === null || Array.isArray(user)) {
    throw new MiniAppError("malformed", "initData user is not an object");
  }
  const u = user as Record<string, unknown>;
  const id =
    typeof u.id === "number" && Number.isFinite(u.id)
      ? String(Math.trunc(u.id))
      : "";
  if (!id) {
    throw new MiniAppError("malformed", "initData user carries no id");
  }
  return {
    id,
    firstName: typeof u.first_name === "string" ? u.first_name : "",
    lastName: typeof u.last_name === "string" ? u.last_name : "",
    username: typeof u.username === "string" ? u.username : "",
    photoUrl: typeof u.photo_url === "string" ? u.photo_url : "",
    authDate,
  };
}
