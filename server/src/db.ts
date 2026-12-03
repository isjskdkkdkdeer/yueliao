// SQLite storage for the standalone YueLiao server: @libsql/client +
// drizzle-orm. The DB file itself is created by migrations — never ship
// a .db file. DB path comes from DB_PATH, default server/data/yueliao.db.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

export type Db = LibSQLDatabase<Record<string, never>>;

export function openDb(path: string): Db {
  mkdirSync(dirname(path), { recursive: true });
  const client = createClient({ url: `file:${path}` });
  return drizzle(client);
}

export function runMigrations(db: Db, migrationsFolder: string): void {
  migrate(db, { migrationsFolder });
}
