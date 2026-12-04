/* Browser identity is carried by the same-origin HttpOnly session cookie.
 * Keep these helpers to accept v18 callers while retiring localStorage secrets.
 * A v18 session without a cookie must sign in once after upgrade.
 */
const LEGACY_KEY = "yl-session-token";

export function getSessionToken(): string {
  clearSessionToken();
  return "yl-browser-session";
}

export function setSessionToken(_token: string): void {
  clearSessionToken();
}

export function clearSessionToken(): void {
  try { window.localStorage.removeItem(LEGACY_KEY); } catch { /* unavailable */ }
}
