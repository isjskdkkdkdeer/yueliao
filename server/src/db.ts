// SQLite storage for the standalone YueLiao server: @libsql/client +
// drizzle-orm. The DB file itself is created by migrations — never ship
// a .db file. DB path comes from DB_PATH, default server/data/yueliao.db.

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createClient } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { sql } from "drizzle-orm";

export type Db = LibSQLDatabase<Record<string, never>>;

export function openDb(path: string): Db {
  mkdirSync(dirname(path), { recursive: true });
  const client = createClient({ url: `file:${path}` });
  return drizzle(client);
}

export async function runMigrations(db: Db, migrationsFolder: string): Promise<void> {
  const config = { migrationsFolder };
  const expected = readMigrationFiles(config);
  // Drizzle selects pending migrations by timestamp, not by validating the
  // historical hashes. A database from a divergent package can therefore
  // silently skip migrations that this release depends on.
  const assertHistory = async (requireComplete: boolean) => {
    const [table] = await db.values(sql`
      SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'
    `);
    const applied = table
      ? await db.values(sql`SELECT hash, created_at FROM __drizzle_migrations ORDER BY rowid`)
      : [];
    if (applied.length > expected.length || (requireComplete && applied.length !== expected.length)) {
      throw new Error("SQLite migration history has the wrong length; use a verified database backup");
    }
    for (const [i, row] of applied.entries()) {
      const match = expected[i];
      if (row[0] !== match?.hash || Number(row[1]) !== match?.folderMillis) {
        throw new Error(`SQLite migration history differs at entry ${i + 1}; do not edit the journal or overwrite the database`);
      }
    }
  };
  await assertHistory(false);
  await migrate(db, config);
  await assertHistory(true);
}
