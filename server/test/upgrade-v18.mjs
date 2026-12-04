// Integration regression: apply historical migrations, write benign fixture
// rows, then upgrade this copy. Never points at a production database.
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

const root = fileURLToPath(new URL("../../", import.meta.url));
const original = join(root, "drizzle");
const folder = await mkdtemp(join(tmpdir(), "yueliao-v18-upgrade-"));
const old = join(folder, "migrations-v18");
const journalPath = "meta/_journal.json";
const db = createClient({ url: "file:" + join(folder, "upgrade.db") });
const orm = drizzle(db);
const count = async (table) => Number((await db.execute("SELECT count(*) AS n FROM " + table)).rows[0].n);

try {
  const journal = JSON.parse(await readFile(join(original, journalPath), "utf8"));
  assert.equal(journal.entries[15]?.tag, "0016_device_sessions_and_per_account_profile");
  assert.ok(journal.entries.length >= 18, "upgrade migrations absent");
  const oldEntries = journal.entries.slice(0, 16);
  await mkdir(join(old, "meta"), { recursive: true });
  await writeFile(join(old, journalPath), JSON.stringify({ ...journal, entries: oldEntries }));
  for (const entry of oldEntries) await copyFile(join(original, entry.tag + ".sql"), join(old, entry.tag + ".sql"));
  await migrate(orm, { migrationsFolder: old });
  assert.equal(await count("__drizzle_migrations"), 16);

  await db.batch([
    "INSERT INTO accounts (id,email,yueliao_id,profile_name,created_at) VALUES (1,'a@example.test','100000001','Legacy A',1),(2,'b@example.test','100000002','Legacy B',1)",
    "INSERT INTO contacts (id,name,phone,note,yueliao_id,created_at) VALUES (1,'Legacy unidentified contact','','','100000002',1)",
    "INSERT INTO conversations (id,contact_id,created_at) VALUES (1,1,1)",
    "INSERT INTO messages (id,conversation_id,sender,original,translation,created_at) VALUES (1,1,'me','legacy sample','',1)",
    "INSERT INTO calls (id,contact_id,contact_name,kind,direction,duration_sec,created_at) VALUES (1,1,'Legacy contact','voice','out',5,1)",
    "INSERT INTO translations (id,source_text,translated_text,from_lang,to_lang,created_at) VALUES (1,'sample','mẫu','zh','vi',1)",
    "INSERT INTO call_captions (id,room,uid,seq,who,speaker_name,original,translation,from_lang,at_sec,created_at) VALUES (1,'legacy-room','legacy-caption',1,'me','Person','sample','mẫu','zh',1,1)",
  ], "write");

  await migrate(orm, { migrationsFolder: original });
  assert.equal(await count("__drizzle_migrations"), journal.entries.length);
  assert.equal(await count("accounts"), 2);
  assert.equal(await count("contacts"), 1);
  assert.equal(await count("conversations"), 1);
  assert.equal(await count("messages"), 1);
  assert.equal(await count("calls"), 1);
  assert.equal(await count("translations"), 1);
  assert.equal(await count("call_captions"), 1);
  const [row] = (await db.execute("SELECT owner_account_id AS owner, name FROM contacts WHERE id=1")).rows;
  assert.equal(row.owner, null, "old contacts must not get a guessed owner");
  assert.equal(row.name, "Legacy unidentified contact");
  const [saved] = (await db.execute("SELECT original FROM messages WHERE id=1")).rows;
  assert.equal(saved.original, "legacy sample");
  await migrate(orm, { migrationsFolder: original });
  assert.equal(await count("__drizzle_migrations"), journal.entries.length);
  assert.equal(await count("messages"), 1);
  console.log("PASS v18 forward upgrade: 16 historical migrations retained, existing records preserved, no guessed owner, restart idempotent");
} finally {
  db.close();
  await rm(folder, { recursive: true, force: true });
}
