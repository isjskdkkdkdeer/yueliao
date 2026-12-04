// Cryptographic primitives used by the standalone account service.
const PBKDF2_ITERATIONS = 100_000;

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export function randomCode(): string {
  const range = 1_000_000;
  const max = Math.floor(2 ** 32 / range) * range;
  const sample = new Uint32Array(1);
  // Reject the incomplete final interval so every six-digit code has
  // exactly the same probability.
  let code: number;
  do { crypto.getRandomValues(sample); code = sample[0]!; } while (code >= max);
  return String(code % range).padStart(6, "0");
}

/* Constant-time string compare for hash hex strings. */
export function hexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashCode(code: string, salt: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt}:${code}`),
  );
  return toHex(new Uint8Array(digest));
}

async function pbkdf2Hex(
  password: string,
  salt: string,
  iterations: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode(salt),
      iterations,
      hash: "SHA-256",
    },
    key,
    256,
  );
  return toHex(new Uint8Array(bits));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomHex(16);
  const digest = await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2:${PBKDF2_ITERATIONS}:${salt}:${digest}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const parts = stored.split(":");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  const salt = parts[2] ?? "";
  const digest = parts[3] ?? "";
  if (!Number.isFinite(iterations) || iterations <= 0 || !salt || !digest) {
    return false;
  }
  const candidate = await pbkdf2Hex(password, salt, iterations);
  return hexEqual(candidate, digest);
}

export async function hashSessionToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`yl-session:${token}`),
  );
  return toHex(new Uint8Array(digest));
}
