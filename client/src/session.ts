/* Device session token: minted by the server at every login
   (email or Telegram) and returned to THIS client only. It lives
   in localStorage — per browser, per phone — and is presented as
   `session_token` on account-sensitive actions so the server
   resolves THIS device's account. Two phones signed in with two
   different Telegram accounts hold two different tokens and stay
   two different YueLiao accounts; the token is the only thing
   that tells the shared server which device is asking.

   When this device has no token (never logged in here, or
   logged out), getSessionToken returns a sentinel that the
   server can never resolve to an account. That matters: a fresh
   phone opening the app must land on the welcome page, not
   inherit whichever account signed in last on the shared
   server — the silent inheritance was the "two phones synced
   into one account" bug. Guarded like the other localStorage
   users (aha.ts): a storage-blocked browser gets the sentinel
   too and simply runs signed-out until a login succeeds. */

const KEY = "yl-session-token";
const NO_SESSION = "yl-no-device-session";

export function getSessionToken(): string {
  try {
    return window.localStorage.getItem(KEY) ?? NO_SESSION;
  } catch {
    return NO_SESSION;
  }
}

export function setSessionToken(token: string): void {
  if (!token) return;
  try {
    window.localStorage.setItem(KEY, token);
  } catch {
    /* storage unavailable: this device stays signed out here */
  }
}

export function clearSessionToken(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}
