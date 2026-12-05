import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const entry = join(root, "server/src/smoke.mjs");
const hostOutput = join(root, "server/dist/host.js");

test("smoke rejects arbitrary endpoints before doing any work", () => {
  const rejected = spawnSync(process.execPath, [entry, "https://do-not-visit.example.test"], {
    cwd: root, encoding: "utf8", timeout: 5_000,
  });
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.doesNotMatch(rejected.stdout, /PASS /);
});

test("smoke preserves existing server output and ignores inherited DB and port", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "yueliao-smoke-contract-"));
  const sentinel = join(tmp, "not-a-test-db");
  const before = existsSync(hostOutput) ? readFileSync(hostOutput) : null;
  const busyPort = createServer();
  try {
    await new Promise((resolve, reject) => busyPort.once("error", reject).listen(0, "127.0.0.1", resolve));
    writeFileSync(sentinel, "unchanged");
    const result = spawnSync(process.execPath, [entry], {
      cwd: root, encoding: "utf8", timeout: 48_000,
      env: { ...process.env, NODE_ENV: "production", DB_PATH: sentinel, HOST: "0.0.0.0", PORT: String(busyPort.address().port) },
    });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    assert.match(result.stdout, /Account isolation smoke: 24\/24 checks passed/);
    assert.equal(readFileSync(sentinel, "utf8"), "unchanged");
    assert.deepEqual(existsSync(hostOutput) ? readFileSync(hostOutput) : null, before);
  } finally {
    if (busyPort.listening) await new Promise(resolve => busyPort.close(resolve));
    rmSync(tmp, { recursive: true, force: true });
  }
});
