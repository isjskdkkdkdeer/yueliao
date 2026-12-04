// Minimal local shim for the `@hatch/space-sdk` server contract.
//
// The YueLiao actions were written against the Hatch space SDK
// (`defineAction`, `z`, `Ctx`, privileged contracts). This file mirrors
// the SDK's server-contract behaviour (brands, validation order, error
// messages) so the action code runs unchanged on a standalone Node +
// Express host. Behaviour is copied from
// `@hatch/space-sdk`'s `server-contract` (see
// `/opt/hatch/skills/spaces/ts-runtime/sdk/src/server-contract.ts`):
// defineAction stamps `__brand: "@hatch/space-sdk/action/v1"`;
// createPrivilegedExecutor rejects an unknown contract, then a contract
// the action did not declare, then request.parse -> transport ->
// response.parse.

import { z } from "zod";
import type { LibSQLDatabase } from "drizzle-orm/libsql";

export { z };

/** A loose JSON value used by streaming `ctx.emit` frames. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * Portable typed drizzle-orm DB surface.
 * The schema TYPE flows from the agent's call site into Drizzle's query
 * types; no schema VALUE crosses into the SDK. Local runtime uses
 * `drizzle-orm/libsql`.
 */
export type SpaceDb<
  TSchema extends Record<string, unknown> = Record<string, never>,
> = Pick<
  LibSQLDatabase<TSchema>,
  "select" | "insert" | "update" | "delete" | "run" | "all" | "get" | "batch"
>;

/** Per-invocation typed DB accessor. */
export type SpaceDbAccessor = <
  TSchema extends Record<string, unknown> = Record<string, never>,
>() => SpaceDb<TSchema>;

/** User identity verified by the local daemon, without a share token. */
export type LocalViewer = {
  source: "local";
  authenticated: true;
  spaceSlug: string;
  userId: string;
  ownerUserId: string;
  isOwner: boolean;
  delegate?: "agent" | "schedule";
};

export type CloudflareViewer = {
  source: "cloudflare";
  authenticated: true;
  shareId: string;
  spaceSlug: string;
  spaceId?: string;
  isOwner: boolean;
  tokenExpiresAt: number;
  tokenId: string;
};

/** What a viewer may do in a Space: read it, run its actions, or edit it. */
export type SpaceRole = "view" | "use" | "edit";

/**
 * A person using the owner's Space from their own Muse, identified by the
 * connection the owner's Muse admitted. Never the owner.
 */
export type PeerViewer = {
  source: "peer";
  authenticated: true;
  spaceSlug: string;
  museId: string;
  name?: string;
  role: SpaceRole;
  isOwner: false;
};

export type Viewer = LocalViewer | CloudflareViewer | PeerViewer;

export type BlobPutData = string | ArrayBuffer | ArrayBufferView | Blob;

export interface BlobPutOptions {
  readonly contentType?: string;
  readonly public?: boolean;
}

export interface BlobUrlOptions {
  readonly expiresInSeconds?: number;
  readonly public?: boolean;
}

export interface BlobMetadata {
  readonly key: string;
  readonly contentType: string;
  readonly size: number;
  readonly sizeBytes: number;
  readonly etag: string;
  readonly visibility: "private" | "public";
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly public: boolean;
}

export interface BlobClient {
  put(key: string, data: BlobPutData, options?: BlobPutOptions): Promise<void>;
  getUrl(key: string, options?: BlobUrlOptions): Promise<string>;
  delete(key: string): Promise<void>;
  head(key: string): Promise<BlobMetadata | null>;
  list(prefix?: string): Promise<BlobMetadata[]>;
}

/** Versioned brand for privileged function descriptors. */
export const PRIVILEGED_CONTRACT_BRAND =
  "@hatch/space-sdk/privileged-contract/v1" as const;

export interface PrivilegedContract<
  Name extends string = string,
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> {
  readonly __brand: typeof PRIVILEGED_CONTRACT_BRAND;
  readonly name: Name;
  readonly request: Req;
  readonly response: Res;
  readonly capabilities?: readonly string[];
  readonly timeoutMs?: number;
}

export type PrivilegedContractSpec<
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> = {
  readonly request: Req;
  readonly response: Res;
  readonly capabilities?: readonly string[];
  readonly timeoutMs?: number;
};

export type PrivilegedContractsFor<
  Specs extends Record<string, PrivilegedContractSpec>,
> = {
  readonly [Name in keyof Specs & string]: PrivilegedContract<
    Name,
    Specs[Name]["request"],
    Specs[Name]["response"]
  >;
};

export type PrivilegedRequest<C extends PrivilegedContract> = z.infer<
  C["request"]
>;
export type PrivilegedResponse<C extends PrivilegedContract> = z.infer<
  C["response"]
>;

export interface PrivilegedExecutor {
  executePrivileged<C extends PrivilegedContract>(
    contract: C,
    args: PrivilegedRequest<C>,
  ): Promise<PrivilegedResponse<C>>;
}

export type PrivilegedTransport = <C extends PrivilegedContract>(
  contract: C,
  args: PrivilegedRequest<C>,
) => Promise<unknown>;

export const PRIVILEGED_HANDLERS_FORMAT =
  "hatch-space-privileged-handlers-v1" as const;

export type PrivilegedHandler<C extends PrivilegedContract = PrivilegedContract> = (
  args: PrivilegedRequest<C>,
) => Promise<PrivilegedResponse<C>> | PrivilegedResponse<C>;

export type PrivilegedHandlersFor<
  Contracts extends Record<string, PrivilegedContract>,
> = {
  readonly [Name in keyof Contracts]?: PrivilegedHandler<Contracts[Name]>;
};

export interface PrivilegedHandlerEntry<C extends PrivilegedContract = PrivilegedContract> {
  readonly contract: C;
  readonly handler: PrivilegedHandler<C>;
}

export interface PrivilegedHandlers {
  readonly format: typeof PRIVILEGED_HANDLERS_FORMAT;
  readonly entries: readonly PrivilegedHandlerEntry[];
}

export function definePrivilegedContracts<
  const Specs extends Record<string, PrivilegedContractSpec>,
>(specs: Specs): PrivilegedContractsFor<Specs> {
  const contracts: Record<string, PrivilegedContract> = {};
  for (const [name, spec] of Object.entries(specs)) {
    contracts[name] = {
      __brand: PRIVILEGED_CONTRACT_BRAND,
      name,
      request: spec.request,
      response: spec.response,
      ...(spec.capabilities !== undefined
        ? { capabilities: spec.capabilities }
        : {}),
      ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
    };
  }
  return contracts as PrivilegedContractsFor<Specs>;
}

export function definePrivilegedHandlers<
  const Contracts extends Record<string, PrivilegedContract>,
>(
  contracts: Contracts,
  handlers: PrivilegedHandlersFor<Contracts>,
): PrivilegedHandlers {
  const entries: PrivilegedHandlerEntry[] = [];
  for (const [key, handler] of Object.entries(handlers)) {
    if (handler === undefined) {
      continue;
    }
    const contract = contracts[key];
    if (!isPrivilegedContract(contract)) {
      throw new Error(
        `privileged handler '${key}' does not have a contract descriptor`,
      );
    }
    entries.push({
      contract,
      handler: handler as PrivilegedHandler,
    });
  }
  return {
    format: PRIVILEGED_HANDLERS_FORMAT,
    entries,
  };
}

/** Runtime check used by workers to recognize privileged descriptors. */
export function isPrivilegedContract(value: unknown): value is PrivilegedContract {
  return (
    typeof value === "object" &&
    value !== null &&
    "__brand" in value &&
    (value as { __brand: unknown }).__brand === PRIVILEGED_CONTRACT_BRAND
  );
}

export function isPrivilegedHandlers(value: unknown): value is PrivilegedHandlers {
  return (
    typeof value === "object" &&
    value !== null &&
    "format" in value &&
    (value as { format: unknown }).format === PRIVILEGED_HANDLERS_FORMAT &&
    Array.isArray((value as { entries?: unknown }).entries)
  );
}

export function createPrivilegedExecutor(
  declared: readonly PrivilegedContract[] | undefined,
  transport: PrivilegedTransport,
): PrivilegedExecutor {
  const declaredNames = new Set((declared ?? []).map((contract) => contract.name));
  return {
    async executePrivileged<C extends PrivilegedContract>(
      contract: C,
      args: PrivilegedRequest<C>,
    ): Promise<PrivilegedResponse<C>> {
      if (!isPrivilegedContract(contract)) {
        throw new Error("ctx.executePrivileged requires a privileged contract descriptor");
      }
      if (!declaredNames.has(contract.name)) {
        throw new Error(
          `ctx.executePrivileged(${contract.name}) was not declared by this action`,
        );
      }
      const parsedArgs = contract.request.parse(args) as PrivilegedRequest<C>;
      const result = await transport(contract, parsedArgs);
      return contract.response.parse(result) as PrivilegedResponse<C>;
    },
  };
}

/** Runtime-neutral context fields available to portable Space actions. */
export interface PortableCtx extends PrivilegedExecutor {
  readonly slug: string;
  readonly invocationId: string;
  readonly spaceDir: string;
  readonly db: SpaceDbAccessor;
  readonly viewer?: Viewer;
  readonly blobs: BlobClient;
  readonly savedProductLists?: readonly string[];
}

/** Versioned brand. Identifies a value as an action definition produced by `defineAction(...)`. */
export const ACTION_BRAND = "@hatch/space-sdk/action/v1" as const;
const LEGACY_ACTION_BRAND = Symbol.for("@hatch/space-sdk/action");

const ACTION_DESCRIPTION_MAX_CHARS = 300;

export interface SharedActionDefinition<
  TCtx extends PortableCtx = PortableCtx,
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> {
  readonly __brand: typeof ACTION_BRAND;
  readonly request: Req;
  readonly response: Res;
  readonly description?: string;
  readonly privileged?: readonly PrivilegedContract[];
  readonly handler: (ctx: TCtx, args: z.infer<Req>) => Promise<z.infer<Res>>;
}

export type ActionFactoryInput<
  TCtx extends PortableCtx,
  Req extends z.ZodType,
  Res extends z.ZodType,
> = {
  request: Req;
  response: Res;
  /** One sentence telling the user's agent what the action does. */
  description?: string;
  privileged?: readonly PrivilegedContract[];
  handler: (ctx: TCtx, args: z.infer<Req>) => Promise<z.infer<Res>>;
};

/** Both runtimes list actions through this, so local and shared catalogs agree. */
export function actionDescription(
  definition: Pick<SharedActionDefinition, "description">,
): string | undefined {
  const description = definition.description?.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  return description ? [...description].slice(0, ACTION_DESCRIPTION_MAX_CHARS).join("") : undefined;
}

/** Bind the shared action implementation to a runtime-specific Ctx type. */
export function createDefineAction<TCtx extends PortableCtx>() {
  return function defineAction<Req extends z.ZodType, Res extends z.ZodType>(
    spec: ActionFactoryInput<TCtx, Req, Res>,
  ): SharedActionDefinition<TCtx, Req, Res> {
    return {
      __brand: ACTION_BRAND,
      request: spec.request,
      response: spec.response,
      ...(spec.description !== undefined ? { description: spec.description } : {}),
      ...(spec.privileged !== undefined ? { privileged: spec.privileged } : {}),
      handler: spec.handler,
    };
  };
}

/** Runtime check used by workers to filter module exports. */
export function isAction(value: unknown): value is SharedActionDefinition {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (
    "__brand" in value &&
    (value as { __brand: unknown }).__brand === ACTION_BRAND
  ) {
    return true;
  }
  return (
    (value as { kind?: unknown }).kind === "action" &&
    (value as { [LEGACY_ACTION_BRAND]?: unknown })[LEGACY_ACTION_BRAND] === true
  );
}

/**
 * The shape every space's `actions.ts` must satisfy. Use as
 * `} satisfies ActionsModule;` to flag stray non-action values without
 * widening the inferred type.
 */
export type ActionsModuleFor<TCtx extends PortableCtx> = Record<
  string,
  Omit<SharedActionDefinition<TCtx>, "handler"> & {
    handler: (ctx: TCtx, args: any) => Promise<any>;
  }
>;

/** React Query key that can be invalidated across open clients for this space. */
export type SpaceQueryKey = readonly JsonValue[];

export interface SpaceQueryInvalidation {
  readonly queryKey: SpaceQueryKey;
}

export interface SpaceQueryInvalidationBatch {
  readonly queryKeys: readonly SpaceQueryKey[];
}

export type SpaceQueryInvalidationInput =
  | SpaceQueryKey
  | SpaceQueryInvalidation
  | SpaceQueryInvalidationBatch;

/** Client for talking back to the main Muse agent that owns this space. */
export interface AgentSendOptions {
  readonly expectsAction?: string;
  readonly dedupeKey?: string;
  readonly allowParallel?: boolean;
}

export type AgentSendResult =
  | {
      ok: true;
      taskId: string;
      agentId: string;
      messageId: string;
    }
  | { ok: false; error: string };

export interface AgentStatusResult {
  readonly taskId: string;
  readonly status:
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "not_found";
  readonly returnContractStatus?:
    | "not_expected"
    | "pending"
    | "satisfied"
    | "unsatisfied";
  readonly agentStatus?: string;
  readonly agentId?: string;
  readonly messageId?: string;
  readonly finalResponse?: string;
  readonly statusMessage?: string;
  readonly failureReason?: string;
  readonly expectedAction?: string;
  readonly completedAction?: string;
}

/** Options for `ctx.agent.spawnTask`. Alias of {@link AgentSendOptions}. */
export type AgentTaskOptions = AgentSendOptions;

/** Result handle from `ctx.agent.spawnTask`. Alias of {@link AgentSendResult}. */
export type AgentTaskResult = AgentSendResult;

export interface AgentClient {
  spawnTask(
    message: string,
    options?: AgentTaskOptions,
  ): Promise<AgentTaskResult>;
  /** @deprecated Prefer {@link spawnTask}. */
  send(message: string, options?: AgentSendOptions): Promise<AgentSendResult>;
  status(taskId: string): Promise<AgentStatusResult>;
}

/** Managed-search client. The standalone host provides no managed tools; the YueLiao actions do not call `ctx.tool`. */
export interface SpaceToolClient {
  // No managed search tools in the standalone host.
}

export interface InferenceCompleteOptions<T extends z.ZodType = z.ZodType> {
  /** Zod schema the model output is validated against. Required. */
  readonly schema: T;
  readonly timeout_secs?: number;
  readonly system?: string;
  readonly images?: readonly InferenceImageInput[];
}

export interface InferenceImageInput {
  readonly dataBase64: string;
  readonly mimeType?: "image/jpeg" | "image/png";
  readonly filename?: string;
  readonly caption?: string;
}

/**
 * Brand string carried on every `InferenceSchemaError` instance. Same
 * pattern as `ACTION_BRAND`: bundle-stable string identity, so cross-bundle
 * recognition via `InferenceSchemaError.is(e)` works even when the
 * thrower and the catcher were bundled separately.
 */
export const INFERENCE_SCHEMA_ERROR_BRAND =
  "@hatch/space-sdk/InferenceSchemaError/v1" as const;

/**
 * Thrown when the model's structured response does not satisfy the Zod
 * schema passed to `complete()`. Inspect `issues` for the per-path
 * validation failures. Prefer the static type guard
 * `InferenceSchemaError.is(e)` over `e instanceof InferenceSchemaError`.
 */
export class InferenceSchemaError extends Error {
  /** @internal — branded property; check via `InferenceSchemaError.is(e)`. */
  readonly __brand: typeof INFERENCE_SCHEMA_ERROR_BRAND =
    INFERENCE_SCHEMA_ERROR_BRAND;
  readonly issues: readonly z.core.$ZodIssue[];
  constructor(issues: readonly z.core.$ZodIssue[]) {
    super(
      `Inference output failed schema validation (${issues.length} issue${
        issues.length === 1 ? "" : "s"
      })`,
    );
    this.name = "InferenceSchemaError";
    this.issues = issues;
  }

  static is(value: unknown): value is InferenceSchemaError {
    if (value instanceof InferenceSchemaError) return true;
    return (
      typeof value === "object" &&
      value !== null &&
      "__brand" in value &&
      (value as { __brand: unknown }).__brand ===
        INFERENCE_SCHEMA_ERROR_BRAND &&
      "issues" in value &&
      Array.isArray((value as { issues: unknown }).issues)
    );
  }
}

export interface InferenceClient {
  /**
   * Direct completion for bounded model-only work (classification,
   * extraction, summarization, formatting, structured generation from
   * data already in hand). The Zod `schema` is required; the response is
   * validated against it before being returned. On validation failure
   * this throws `InferenceSchemaError`. The returned value is the typed,
   * parsed shape — never call `JSON.parse` on it.
   */
  complete<T extends z.ZodType>(
    prompt: string,
    options: InferenceCompleteOptions<T>,
  ): Promise<z.infer<T>>;
}

/** Per-invocation context passed to every action handler. */
export interface Ctx extends PortableCtx {
  readonly sessionToken?: string;
  readonly captionFinalOnly?: boolean;
  readonly agent: AgentClient;
  readonly inference: InferenceClient;
  readonly tool: SpaceToolClient;
  /** Emit a streaming frame. No-op on non-streaming actions. */
  emit(data: JsonValue): void;
  /**
   * Signal every open client for this Space to refetch React Query data.
   * The standalone host is a no-op here: the client invalidates explicitly.
   */
  invalidateQueries(invalidation?: SpaceQueryInvalidationInput): void;
}

/** Define a single action. The schemas drive runtime validation and typing. */
export const defineAction = createDefineAction<Ctx>();

/**
 * The `Ctx`-bound action definition, mirroring `@hatch/space-sdk`'s own
 * `ActionDefinition` export (the `SharedActionDefinition` interface above
 * is the portable shape; this alias binds it to this host's `Ctx`).
 */
export type ActionDefinition<
  Req extends z.ZodType = z.ZodType,
  Res extends z.ZodType = z.ZodType,
> = SharedActionDefinition<Ctx, Req, Res>;

export type ActionsModule = ActionsModuleFor<Ctx>;
