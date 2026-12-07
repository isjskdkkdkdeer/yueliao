// Standalone RPC layer for the YueLiao Vite app.
//
// Replaces the `@hatch/space-sdk/client` surface the client used inside the
// Hatch TS-space: the typed action client, the shared TanStack Query client,
// the save-failure notice, and the base64 file helpers. The wire contract is
// unchanged and fixed: POST same-origin `/actions` with JSON
// `{ action, args, actionCallId }`; `{ data }` on success, `{ error }` on
// failure. In dev, Vite proxies `/actions` to the server on :3001.
//
// The base64 helpers and the failure-notice logic below are adapted from
// @hatch/space-sdk (dist/client/file-encoding.js and
// dist/client/failure-notice.js) with the same semantics; the QueryClient
// defaults mirror the SDK's (staleTime 30s, no refetch on window focus, no
// retries for plain action errors, failure notice for unhandled mutation
// errors).

import { MutationCache, QueryClient } from "@tanstack/react-query";

/** Request shape for an action on a typed action client, by name. */
export type ApiRequest<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Parameters<C[K]>[0];

/** Response shape for an action on a typed action client, by name. */
export type ApiResponse<
  C extends Record<string, (args: never) => Promise<unknown>>,
  K extends keyof C,
> = Awaited<ReturnType<C[K]>>;

// The server's `Actions` map is a record of action definitions, each with a
// `request` schema (its `_input` is the args type) and a `response` schema
// (its `_output` is the result type). When a definition carries no `_input` /
// `_output` phantom fields, the schema type itself is used as-is.
type RequestInput<T> = T extends { _input: infer I } ? I : T;
type ResponseOutput<T> = T extends { _output: infer O } ? O : T;

type ActionOptions = { signal?: AbortSignal };

export type ActionClient<A extends Record<string, unknown>> = {
  [K in keyof A]: A[K] extends { request: infer Req; response: infer Res }
    ? (args: RequestInput<Req>, options?: ActionOptions) => Promise<ResponseOutput<Res>>
    : A[K] extends (...args: infer P) => infer R
      ? (...args: P) => Promise<Awaited<R>>
      : (args: never) => Promise<unknown>;
};

function createActionCallId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `yueliao-action-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2)}`;
}

export function createActionClient<A extends Record<string, unknown>>(): ActionClient<A> {
  const invokeAction = async (name: string, args: unknown, options?: ActionOptions): Promise<unknown> => {
    const actionCallId = createActionCallId();
    const response = await fetch("/actions", {
      method: "POST",
      credentials: "same-origin",
      signal: options?.signal,
      headers: {
        "content-type": "application/json",
        // Request correlation; the server also reads `actionCallId` from the body.
        "x-request-id": actionCallId,
      },
      body: JSON.stringify({ action: name, args: args ?? {}, actionCallId }),
    });
    let body: { data?: unknown; error?: unknown } | null = null;
    try {
      body = (await response.json()) as { data?: unknown; error?: unknown };
    } catch {
      body = null;
    }
    const hasError =
      body !== null &&
      typeof body === "object" &&
      "error" in body &&
      body.error !== undefined &&
      body.error !== null &&
      body.error !== "";
    if (!response.ok || hasError) {
      const detail =
        hasError && body !== null
          ? String(body.error)
          : `HTTP ${response.status}`;
      throw new Error(`action ${name} error: ${detail}`);
    }
    const changesIdentity = [
      "registerAccount", "loginWithPassword", "loginWithCode", "loginWithTelegram", "loginWithTelegramMiniApp", "deleteAccount",
    ].includes(name) || (name === "updateSettings" &&
      (args as { logged_out?: boolean } | null)?.logged_out === true);
    if (changesIdentity) {
      // Do not let a late response or fresh cache from a former account
      // reappear on the next user's screen.
      const privateKeys = new Set([
        "settings", "incoming-call", "contacts", "conversations", "messages",
        "calls", "translations", "glossary", "settings-counts", "feedback",
      ]);
      const scope = { predicate: (query: { queryKey: readonly unknown[] }) =>
        privateKeys.has(String(query.queryKey[0])) };
      await spaceQueryClient.cancelQueries(scope);
      spaceQueryClient.removeQueries(scope);
      const settings = (body?.data as { settings?: unknown } | undefined)?.settings;
      if (settings) spaceQueryClient.setQueryData(["settings"], { settings });
    }
    return body?.data;
  };

  return new Proxy({} as ActionClient<A>, {
    get(_target, name) {
      // Symbol keys (Symbol.toPrimitive, Symbol.iterator, etc.) and
      // promise-protocol property names (then/catch/finally) must NOT
      // resolve to a phantom action. If `then` returned a function, any
      // accidental `await client` or `Promise.resolve(client)` would
      // see a thenable and call our function with (resolve, reject) as
      // its args — firing a network POST to a non-existent action named
      // "then". Same hazard for `catch`/`finally` in some
      // promise-chaining utilities.
      if (typeof name !== "string") {
        return undefined;
      }
      if (name === "then" || name === "catch" || name === "finally") {
        return undefined;
      }
      return (args: unknown, options?: ActionOptions) => invokeAction(name, args, options);
    },
  });
}

// --- Save-failure notice (adapted from @hatch/space-sdk failure-notice) ---

/**
 * The page's own wording for the notice: the text to show, `null` to show
 * nothing (the page already shows this failure), or `undefined` to keep
 * `message`, the error's own message.
 */
export type FailureNoticeText = (
  error: unknown,
  message: string,
) => string | null | undefined;

const NOTICE_ID = "hatch-space-failure-notice";
const VISIBLE_MS = 6_000;
const FALLBACK = "Something went wrong. Please try again.";

let hideTimer: ReturnType<typeof setTimeout> | undefined;
let pageText: FailureNoticeText | undefined;

/** Lets a page word the automatic save-failure notice in its own language. */
export function setFailureNoticeText(text: FailureNoticeText | undefined): void {
  pageText = text;
}

function noticeText(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    (error as { name?: unknown }).name === "SpaceActionError"
  ) {
    const message = (error as Error).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return FALLBACK;
}

/** Shows `error`'s readable message at the bottom of the page for a few seconds. */
export function showFailureNotice(error: unknown): void {
  if (typeof document === "undefined" || document.body === null) return;
  const message = noticeText(error);
  let text: string | null | undefined;
  try {
    text = pageText?.(error, message);
  } catch {
    text = undefined;
  }
  if (text === null || text === "") return;
  let notice = document.getElementById(NOTICE_ID);
  if (notice === null) {
    notice = document.createElement("div");
    notice.id = NOTICE_ID;
    notice.setAttribute("role", "alert");
    Object.assign(notice.style, {
      position: "fixed",
      left: "16px",
      right: "16px",
      bottom: "calc(16px + var(--bottom-padding, 0px) + env(safe-area-inset-bottom, 0px))",
      width: "fit-content",
      maxWidth: "480px",
      marginInline: "auto",
      // Never blocks the controls under it, such as a bottom tab bar.
      pointerEvents: "none",
      padding: "12px 16px",
      borderRadius: "12px",
      background: "var(--text, #1c1c1e)",
      color: "var(--bg, #ffffff)",
      font: "500 15px/1.4 system-ui, -apple-system, sans-serif",
      whiteSpace: "pre-line",
      boxShadow: "0 6px 24px rgba(0, 0, 0, 0.2)",
      zIndex: "2147483647",
    });
    document.body.appendChild(notice);
  }
  notice.textContent = text ?? message;
  notice.hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    if (notice !== null) notice.hidden = true;
  }, VISIBLE_MS);
}

// --- Shared TanStack Query client ---
//
// Mirrors the SDK's defaults: staleTime 30s, no refetch on window focus, and
// a MutationCache that shows the failure notice for a mutation with no
// `onError`/`onSettled` of its own, so a save with no handler is never
// silent. The SDK retried only `SpaceActionError`s flagged retry-safe; this
// client throws plain `Error`s, so queries never retry.

export const spaceQueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (
        mutation.options.onError === undefined &&
        mutation.options.onSettled === undefined
      ) {
        showFailureNotice(error);
      }
    },
  }),
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

// --- Base64 helpers (adapted from @hatch/space-sdk file-encoding) ---

/**
 * Base64-encode raw bytes. Uses the engine's native
 * `Uint8Array.prototype.toBase64` when present; older engines fall back to
 * building the intermediate binary string in bounded 32 KB chunks (small
 * enough to never hit the call-argument limit, large enough that a phone
 * photo costs a few hundred calls instead of millions) and encoding once
 * with `btoa`. Safe for payloads of any size a Space realistically accepts.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toBase64?: () => string };
  if (typeof native.toBase64 === "function") {
    return native.toBase64();
  }
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
  }
  return btoa(binary);
}

/**
 * Read a browser `File`/`Blob` (file input, drag-drop, camera capture) into
 * the `{ dataBase64, mimeType }` shape the server accepts for uploads.
 */
export async function fileToBase64(
  file: File | Blob,
): Promise<{ dataBase64: string; mimeType: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    dataBase64: bytesToBase64(bytes),
    mimeType: file.type || "application/octet-stream",
  };
}
