/* OpenID Connect helpers for the Telegram Login provider
   (Authorization Code Flow + PKCE, S256).

   This module is deliberately free of SDK / host imports — pure
   WebCrypto only — so the exact verification code that runs in
   the privileged token-exchange handler can also be exercised
   offline with test vectors (an RSA keypair minted in the test,
   a JWKS built from it, and hand-signed tokens: valid, tampered,
   wrong issuer / audience, expired, wrong nonce). The privileged
   handler fetches Telegram's real JWKS and passes it in; nothing
   here trusts a token until every check below has passed:

   - alg is RS256 and the header's kid exists in the JWKS;
   - the RSASSA-PKCS1-v1_5 / SHA-256 signature verifies against
     that JWK;
   - iss is exactly the expected issuer;
   - aud contains the expected audience (the client ID);
   - exp is in the future (with a small clock-skew allowance)
     and iat is not in the future;
   - nonce equals the nonce the client generated for this flow
     (replay protection, together with the one-time code and the
     state check the client performs before calling in).

   Telegram has no UserInfo endpoint: every profile claim used by
   the app (sub, name, preferred_username, picture) comes from
   this verified ID token. */

// Standalone (Node) adaptation: the artifact runs under Bun, whose
// lib supplies the WebCrypto `CryptoKey` global type; the Node
// server's lib (ES2022, no DOM) only has it under `webcrypto`.
// Type-only import — erased at compile, runtime stays pure WebCrypto.
import type { webcrypto } from "node:crypto";

export interface Jwk {
  kty?: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
}

export interface Jwks {
  keys: Jwk[];
}

export interface TelegramIdClaims {
  sub: string;
  name: string;
  username: string;
  picture: string;
}

export type OidcErrorCode =
  | "malformed"
  | "bad_signature"
  | "bad_issuer"
  | "bad_audience"
  | "expired"
  | "bad_nonce";

export class OidcError extends Error {
  code: OidcErrorCode;
  constructor(code: OidcErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const CLOCK_SKEW_SEC = 60;

export function base64UrlDecode(segment: string): Uint8Array {
  const b64 = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeJsonSegment(segment: string): Record<string, unknown> {
  const text = new TextDecoder().decode(base64UrlDecode(segment));
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new OidcError("malformed", "JWT segment is not a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/* PKCE S256: BASE64URL(SHA256(verifier)) — the challenge the
   client sends to the authorize endpoint for a verifier it keeps
   in sessionStorage. Exported for the test vectors (RFC 7636
   appendix B) and used by the self-test to prove the shape. */
export async function pkceChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64UrlEncode(new Uint8Array(digest));
}

/* Verifies an ID token against a JWKS document and returns the
   Telegram profile claims. Throws OidcError with a stable code on
   every failure — the caller maps codes to user-facing wording,
   never the other way round. */
export async function verifyIdToken(
  idToken: string,
  jwks: Jwks,
  expected: {
    issuer: string;
    audience: string;
    nonce: string;
    /* Seconds since epoch; injectable so tests can pin time. */
    nowSec?: number;
  },
): Promise<TelegramIdClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) {
    throw new OidcError("malformed", "ID token is not a JWT");
  }
  const [headerSeg, payloadSeg, signatureSeg] = parts as [
    string,
    string,
    string,
  ];
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeJsonSegment(headerSeg);
    payload = decodeJsonSegment(payloadSeg);
  } catch (e) {
    if (e instanceof OidcError) throw e;
    throw new OidcError("malformed", "ID token segments are not valid JSON");
  }
  if (header.alg !== "RS256") {
    throw new OidcError("bad_signature", `Unexpected alg: ${String(header.alg)}`);
  }
  const kid = typeof header.kid === "string" ? header.kid : "";
  const jwk = jwks.keys.find((k) => k.kid === kid && k.kty === "RSA");
  if (!jwk || !jwk.n || !jwk.e) {
    throw new OidcError("bad_signature", "No matching RSA key in JWKS");
  }
  let key: webcrypto.CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", use: "sig" },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
  } catch {
    throw new OidcError("bad_signature", "JWKS key could not be imported");
  }
  let signatureOk = false;
  try {
    signatureOk = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      base64UrlDecode(signatureSeg),
      new TextEncoder().encode(`${headerSeg}.${payloadSeg}`),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) {
    throw new OidcError("bad_signature", "ID token signature does not verify");
  }
  if (payload.iss !== expected.issuer) {
    throw new OidcError("bad_issuer", `Unexpected iss: ${String(payload.iss)}`);
  }
  const aud = payload.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(expected.audience)) {
    throw new OidcError("bad_audience", "ID token audience does not match the client ID");
  }
  const now = expected.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = typeof payload.exp === "number" ? payload.exp : NaN;
  if (!Number.isFinite(exp) || exp + CLOCK_SKEW_SEC < now) {
    throw new OidcError("expired", "ID token has expired");
  }
  const iat = typeof payload.iat === "number" ? payload.iat : null;
  if (iat !== null && iat - CLOCK_SKEW_SEC > now) {
    throw new OidcError("expired", "ID token was issued in the future");
  }
  if (payload.nonce !== expected.nonce) {
    throw new OidcError("bad_nonce", "ID token nonce does not match this login flow");
  }
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) {
    throw new OidcError("malformed", "ID token carries no sub");
  }
  return {
    sub,
    name: typeof payload.name === "string" ? payload.name : "",
    username:
      typeof payload.preferred_username === "string"
        ? payload.preferred_username
        : "",
    picture: typeof payload.picture === "string" ? payload.picture : "",
  };
}
