/* Telegram Login (OpenID Connect) — client side of the
   Authorization Code Flow + PKCE (S256).

   The flow: startTelegramLogin mints state / nonce / a PKCE
   verifier, keeps them in sessionStorage (they never leave this
   tab), and sends the browser to Telegram's authorize endpoint
   with the S256 challenge. Telegram redirects back to
   /auth/telegram/callback?code=…&state=…; App.tsx spots that on
   load, hands the params to completeTelegramLogin, which checks
   state against sessionStorage BEFORE the code is sent anywhere,
   then calls the server action that exchanges code + verifier
   and verifies the ID token. The client secret is never here —
   the client only ever holds the public client ID and its own
   one-time flow secrets. */

import { api, type ApiResponse } from "./api";
import { setSessionToken } from "./session";

const STORAGE_KEY = "yl-tg-oauth";
const AUTHORIZE_URL = "https://oauth.telegram.org/auth";

interface PendingFlow {
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
}

function randomBase64Url(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function sha256Base64Url(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  let binary = "";
  for (const b of new Uint8Array(digest)) binary += String.fromCharCode(b);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/* Telegram Mini App (WebApp) initData: when the app runs inside
   Telegram, window.Telegram.WebApp.initData is a signed query
   string Telegram generated for this user. The client only
   forwards the raw string — the server verifies the HMAC with
   the bot token and takes the user id from the verified data.
   Returns null outside Telegram (plain browser / WebView), where
   the OIDC redirect flow below is used instead. */
export function readTelegramMiniAppInitData(): string | null {
  const initData = window.Telegram?.WebApp?.initData;
  return typeof initData === "string" && initData.length > 0
    ? initData
    : null;
}

/* Finishes a Mini App login: hands the raw initData to the server
   exchange and returns its response (settings + session token).
   The device session token is this phone's login from now on,
   exactly as with the OIDC flow. Server refusals propagate as
   errors for the caller to map to user-facing wording. */
export async function loginWithTelegramMiniApp(
  initData: string,
): Promise<ApiResponse<typeof api, "loginWithTelegramMiniApp">> {
  const res = await api.loginWithTelegramMiniApp({ init_data: initData });
  setSessionToken(res.session_token);
  return res;
}

/* The callback this deployment registers with @BotFather
   (Bot Settings → Web Login): the app's own origin plus the
   fixed callback path, so the same build works on the production
   domain and any future host. The server exchange receives this
   exact string as redirect_uri — Telegram compares it against
   the authorization request. */
export function telegramRedirectUri(): string {
  return `${window.location.origin}/auth/telegram/callback`;
}

export async function startTelegramLogin(clientId: string): Promise<void> {
  const pending: PendingFlow = {
    state: randomBase64Url(24),
    nonce: randomBase64Url(24),
    // 43–128 chars per RFC 7636; 64 random bytes → 86 chars.
    verifier: randomBase64Url(64),
    redirectUri: telegramRedirectUri(),
  };
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  const challenge = await sha256Base64Url(pending.verifier);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: pending.redirectUri,
    response_type: "code",
    scope: "openid profile",
    state: pending.state,
    nonce: pending.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  window.location.assign(`${AUTHORIZE_URL}?${params.toString()}`);
}

export interface TelegramCallbackParams {
  code: string | null;
  state: string | null;
  /* Telegram's own error (e.g. the user declined on the
     authorize page) — surfaced as a cancellation, never a login. */
  error: string | null;
}

/* Detects the Telegram callback on the URL the app was opened
   with: the fixed callback path, or — when a host serves the app
   at its root for the callback too — bare code/state params. */
export function readTelegramCallback(): TelegramCallbackParams | null {
  const search = new URLSearchParams(window.location.search);
  const code = search.get("code");
  const state = search.get("state");
  const error = search.get("error");
  const onCallbackPath = window.location.pathname.includes(
    "/auth/telegram/callback",
  );
  if (!onCallbackPath && !code && !error) return null;
  if (!onCallbackPath && code && !sessionStorage.getItem(STORAGE_KEY)) {
    // code/state params with no pending flow in this tab are not
    // ours (some other flow's leftovers) — leave them alone.
    return null;
  }
  return { code, state, error };
}

/* Removes the callback params from the address bar without a
   navigation, so a refresh never replays the one-time code. */
export function clearTelegramCallbackFromUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("code");
  url.searchParams.delete("state");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  const path = url.pathname.includes("/auth/telegram/callback")
    ? url.pathname.replace(/\/auth\/telegram\/callback\/?$/, "/") || "/"
    : url.pathname;
  window.history.replaceState(null, "", `${path}${url.search}${url.hash}`);
}

export type TelegramLoginOutcome =
  | { status: "cancelled" }
  | { status: "state_mismatch" }
  | { status: "ok" };

/* Finishes the flow: verifies state against sessionStorage
   (a mismatch means this callback did not come from the flow
   this tab started — the code is dropped, never sent), then
   hands code + verifier + nonce + redirect_uri to the server
   exchange. The pending flow is consumed either way, so no part
   of it can be replayed. Server refusals propagate as errors for
   the caller to map to user-facing wording. */
export async function completeTelegramLogin(
  params: TelegramCallbackParams,
): Promise<TelegramLoginOutcome> {
  const raw = sessionStorage.getItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  if (params.error || !params.code) return { status: "cancelled" };
  if (!raw) return { status: "state_mismatch" };
  let pending: PendingFlow;
  try {
    pending = JSON.parse(raw) as PendingFlow;
  } catch {
    return { status: "state_mismatch" };
  }
  if (!params.state || params.state !== pending.state) {
    return { status: "state_mismatch" };
  }
  const res = await api.loginWithTelegram({
    code: params.code,
    code_verifier: pending.verifier,
    redirect_uri: pending.redirectUri,
    nonce: pending.nonce,
  });
  // The device session token is this phone's login from now on:
  // it is what keeps this Telegram account's YueLiao identity on
  // this device even when another phone signs in elsewhere.
  setSessionToken(res.session_token);
  return { status: "ok" };
}
