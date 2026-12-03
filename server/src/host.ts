// Standalone YueLiao server (Node + Express host for the ported actions).
//
// RPC contract (fixed, mirrors the Hatch artifact): POST /actions with
// JSON { action, args, actionCallId } returns { data } on success or
// { error } on failure. Error bodies never carry stack traces or key
// values. GET /api/health returns { ok: true }.
//
// Boot: load .env, open the SQLite DB, run drizzle migrations, then
// listen. The client (client/dist) is served statically when built;
// otherwise a plain message says so.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { Actions } from "./actions.js";
import { createFriendsRouter, revokeFriendSession } from "./friends.js";
import { openDb, runMigrations, type Db } from "./db.js";
import { createInferenceClient } from "./inference.js";
import { privilegedHandlers } from "./privileged.js";
import {
  createPrivilegedExecutor,
  type AgentClient,
  type BlobClient,
  type Ctx,
  type PrivilegedContract,
  type PrivilegedTransport,
  type SpaceDbAccessor,
} from "./sdk.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Compiled host lives in server/dist; source root is server/.
const serverDir = resolve(__dirname, "..");
const repoRoot = resolve(serverDir, "..");

// .env: repo root first (the documented location), then server/.env,
// then the working directory. dotenv never overrides a variable that
// is already set, so an explicitly exported value always wins.
dotenv.config({ path: resolve(repoRoot, ".env") });
dotenv.config({ path: resolve(serverDir, ".env") });
dotenv.config();

const DB_PATH =
  process.env.DB_PATH?.trim() || resolve(serverDir, "data", "yueliao.db");
const PORT_RAW = Number.parseInt(process.env.PORT ?? "3001", 10);
const PORT = Number.isFinite(PORT_RAW) && PORT_RAW > 0 ? PORT_RAW : 3001;

function migrationsFolder(): string {
  for (const candidate of [
    resolve(repoRoot, "drizzle"),
    resolve(process.cwd(), "drizzle"),
  ]) {
    if (existsSync(resolve(candidate, "meta", "_journal.json"))) return candidate;
  }
  throw new Error(
    "Drizzle migrations folder not found (looked for drizzle/meta/_journal.json)",
  );
}

function clientDistDir(): string | undefined {
  // Probe ../../client/dist relative to the compiled host file first,
  // falling back to ../client/dist.
  for (const candidate of [
    resolve(__dirname, "..", "..", "client", "dist"),
    resolve(__dirname, "..", "client", "dist"),
  ]) {
    if (existsSync(resolve(candidate, "index.html"))) return candidate;
  }
  return undefined;
}

function errorMessage(e: unknown): string {
  const message = e instanceof Error ? e.message : "Action failed";
  return message.slice(0, 500) || "Action failed";
}

type ActionEntry = {
  request: { parse: (args: unknown) => unknown };
  response: { parse: (result: unknown) => unknown };
  privileged?: readonly PrivilegedContract[];
  handler: (ctx: Ctx, args: unknown) => Promise<unknown>;
};

function lookupAction(name: string): ActionEntry | undefined {
  const mod = Actions as unknown as Record<string, unknown>;
  const value = mod[name];
  if (typeof value !== "object" || value === null) return undefined;
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.handler !== "function" ||
    typeof rec.request !== "object" ||
    rec.request === null ||
    typeof (rec.request as { parse?: unknown }).parse !== "function" ||
    typeof rec.response !== "object" ||
    rec.response === null ||
    typeof (rec.response as { parse?: unknown }).parse !== "function"
  ) {
    return undefined;
  }
  return value as unknown as ActionEntry;
}

let db: Db;

const privilegedTransport: PrivilegedTransport = async (
  contract,
  parsedArgs,
) => {
  const entry = privilegedHandlers.entries.find(
    (e) => e.contract.name === contract.name,
  );
  if (!entry) {
    throw new Error(`No privileged handler for '${contract.name}'`);
  }
  const handler = entry.handler as unknown as (
    args: unknown,
  ) => unknown | Promise<unknown>;
  return handler(parsedArgs);
};

// Minimal stubs for Ctx surfaces this app's actions never use.
// agent/tool/blobs/viewer exist so the Ctx type is satisfied; anything
// calling them gets an explicit "not available" failure, never a fake.
const agentStub: AgentClient = {
  async spawnTask() {
    return { ok: false, error: "Background agent tasks are not available in the standalone server" };
  },
  async send() {
    return { ok: false, error: "Background agent tasks are not available in the standalone server" };
  },
  async status(taskId) {
    return { taskId, status: "not_found" };
  },
};

const blobsStub: BlobClient = {
  async put() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async getUrl() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async delete() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async head() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
  async list() {
    throw new Error("Blob storage is not configured in the standalone server");
  },
};

function makeCtx(privileged: readonly PrivilegedContract[] | undefined): Ctx {
  return {
    slug: "yueliao",
    invocationId: randomUUID(),
    spaceDir: serverDir,
    db: (() => db) as unknown as SpaceDbAccessor,
    blobs: blobsStub,
    agent: agentStub,
    inference: createInferenceClient(),
    tool: {},
    emit: () => {},
    // No-op: the client invalidates explicitly after mutations.
    invalidateQueries: () => {},
    ...createPrivilegedExecutor(privileged, privilegedTransport),
  };
}

function main(): void {
  db = openDb(DB_PATH);
  runMigrations(db, migrationsFolder());

  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api/friends", createFriendsRouter(db));

  app.post("/actions", async (req, res) => {
    const body = req.body as
      | { action?: unknown; args?: unknown; actionCallId?: unknown }
      | undefined;
    const name = typeof body?.action === "string" ? body.action : "";
    const action = lookupAction(name);
    if (!action) {
      res.status(404).json({ error: `Unknown action: ${name || "(missing)"}` });
      return;
    }
    let parsedArgs: unknown;
    try {
      parsedArgs = action.request.parse(body?.args ?? {});
    } catch (e) {
      res.status(400).json({ error: errorMessage(e) });
      return;
    }
    try {
      const ctx = makeCtx(action.privileged);
      const result = await action.handler(ctx, parsedArgs);
      const data = action.response.parse(result);
      if (name === "updateSettings" && (parsedArgs as { logged_out?: boolean }).logged_out === true) {
        await revokeFriendSession(db, req, res);
      }
      res.json({ data });
    } catch (e) {
      res.status(500).json({ error: errorMessage(e) });
    }
  });

  const clientDir = clientDistDir();
  if (clientDir) {
    app.use(express.static(clientDir));
    app.get("*", (_req, res) => {
      res.sendFile(resolve(clientDir, "index.html"));
    });
  } else {
    app.get("*", (_req, res) => {
      res
        .status(503)
        .type("text")
        .send(
          "YueLiao client is not built yet. Run the client build first (npm run build --prefix client), then restart the server.",
        );
    });
  }

  // Malformed JSON (and friends) get a JSON error, never an HTML page
  // with a stack trace.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: "Invalid JSON body" });
      return;
    }
    next(err);
  });

  app.listen(PORT, () => {
    console.log(`YueLiao server listening on http://localhost:${PORT}`);
  });
}

try {
  main();
} catch (e) {
  console.error(`Failed to start YueLiao server: ${errorMessage(e)}`);
  process.exit(1);
}
