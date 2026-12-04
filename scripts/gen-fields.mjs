// Regenerates client/src/fields.generated.ts from server/src/actions.ts.
//
// Usage: node scripts/gen-fields.mjs [--check]
//   --check  only compare; never write.
//
// The script bundles server/src/actions.ts with esbuild (resolved from
// client/node_modules first — the client toolchain ships esbuild via
// Vite — then server/node_modules, then the repo root), imports the
// bundle's `Actions` export, and derives one field-props object per
// action from its Zod request schema.
//
// The derivation is vendored from @hatch/space-sdk's
// `dist/client/field-props.js` (`describeRequest`): form-input
// attributes read from the same Zod request schema the server enforces,
// so the page and the server can't disagree about a field's limits.
// Object traversal and numeric attribute handling are adapted from
// @hatch/space-sdk; scalar bounds use the public Zod JSON Schema API.
//
// The committed file is only overwritten when the regenerated output
// differs; otherwise the script reports a byte-for-byte match.

import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");
const serverDir = join(repoRoot, "server");
const clientDir = join(repoRoot, "client");
const actionsPath = join(serverDir, "src", "actions.ts");
const outPath = join(clientDir, "src", "fields.generated.ts");
const checkOnly = process.argv.includes("--check");

const require = createRequire(join(repoRoot, "scripts", "gen-fields.mjs"));

/** Resolve esbuild: client/node_modules first, then server, then root. */
function resolveEsbuild() {
  const bases = [clientDir, serverDir, repoRoot];
  for (const base of bases) {
    try {
      const resolved = require.resolve("esbuild", { paths: [base] });
      return { esbuildPath: resolved, base };
    } catch {
      // Try the next location.
    }
  }
  throw new Error(
    "esbuild not found. Run npm install (client, server or repo root) first — " +
      "the client toolchain (Vite) provides esbuild under client/node_modules.",
  );
}

/* --- Vendored from @hatch/space-sdk dist/client/field-props.js --- */
const WRAPPERS = new Set(["optional", "nullable", "default", "prefault", "readonly", "catch"]);
/** The fields of a request schema, or `{}` when the request is not an object. */
export function describeRequest(schema) {
  const node = schema;
  if (node?._zod?.def.type !== "object") {
    return {};
  }
  return describe(node, "", new Set());
}
// `active` holds the object schemas on the current path, so a self-referencing
// schema (a category with child categories) stops at its first repeat.
// A field inside an optional section (`.optional()`, `.nullable()`, `.default()`) or a list
// item is never `required`: the server accepts the section left empty, and the box that adds a
// list item is empty again once the item is added.
function describe(start, name, active, parentOptional = false) {
  let node = start;
  let optional = parentOptional;
  while (WRAPPERS.has(node._zod.def.type) && node._zod.def.innerType !== undefined) {
    if (node._zod.def.type !== "readonly" && node._zod.def.type !== "catch") {
      optional = true;
    }
    node = node._zod.def.innerType;
  }
  const def = node._zod.def;
  if (def.type === "object" && def.shape !== undefined) {
    if (active.has(node)) return {};
    active.add(node);
    const fields = {};
    for (const [field, child] of Object.entries(def.shape)) {
      fields[field] = describe(child, field, active, optional);
    }
    active.delete(node);
    return fields;
  }
  if (def.type === "array" && def.element !== undefined) {
    return describe(def.element, name, active, true);
  }
  return scalar(node, name, optional);
}
function scalar(node, name, optional) {
  const props = { name };
  const kind = node._zod.def.type;
  if (kind !== "string" && kind !== "number") return props;
  // A scalar is already unwrapped by describe(). This public serialization
  // retains the constraints even when Zod changes internal check storage.
  const spec = node.toJSONSchema({ io: "input", unrepresentable: "any" });
  if (kind === "string") {
    if (spec.minLength !== undefined && spec.minLength > 0) {
      props.minLength = spec.minLength;
      if (!optional) props.required = true;
    }
    if (spec.maxLength !== undefined) props.maxLength = spec.maxLength;
    if (spec.format === "email" || spec.format === "uri") {
      props.type = spec.format === "uri" ? "url" : "email";
      if (!optional) props.required = true;
    }
    return props;
  }
  if (kind === "number") {
    // An exclusive bound on an integer becomes the next allowed whole number;
    // on a decimal it stays the bound itself (HTML has no exclusive bound), and
    // the server still rejects the bound with a readable `SpaceActionError`.
    const integer = spec.type === "integer";
    const step = integer ? 1 : 0;
    props.type = "number";
    props.step = integer ? 1 : "any";
    if (!optional) props.required = true;
    const min = tightest(Math.max, spec.minimum, spec.exclusiveMinimum, step);
    const max = tightest(Math.min, spec.maximum, spec.exclusiveMaximum, -step);
    if (min !== undefined) props.min = min;
    if (max !== undefined) props.max = max;
  }
  return props;
}
// `.int()` adds the safe-integer range as its own bound; it is not a limit a
// person could reach by typing, so it never becomes an attribute.
function tightest(pick, inclusive, exclusive, integerStep) {
  const bounds = [inclusive, exclusive === undefined ? undefined : exclusive + integerStep].filter(
    (bound) => bound !== undefined && Number.isFinite(bound) && Math.abs(bound) < Number.MAX_SAFE_INTEGER,
  );
  return bounds.length === 0 ? undefined : bounds.reduce(pick);
}
/* --- End vendored @hatch/space-sdk code --- */

function render(fields) {
  return (
    `// Generated from server/src/actions.ts by scripts/gen-fields.mjs — do not edit by hand.\n` +
    `// Field props mirror the Zod request schemas the server enforces (same\n` +
    `// derivation as @hatch/space-sdk/fields' actionFields macro).\n` +
    `export const FIELDS = ${JSON.stringify(fields, null, 2)} as const;\n` +
    `\n` +
    `export type FieldProps = {\n` +
    `  name?: string;\n` +
    `  type?: string;\n` +
    `  required?: boolean;\n` +
    `  minLength?: number;\n` +
    `  maxLength?: number;\n` +
    `  min?: number;\n` +
    `  max?: number;\n` +
    `  step?: number | "any";\n` +
    `};\n` +
    `\n` +
    `export function actionFields<T>(_phantom?: T): typeof FIELDS {\n` +
    `  return FIELDS;\n` +
    `}\n`
  );
}

async function main() {
  const { esbuildPath, base } = resolveEsbuild();
  const { build } = await import(pathToFileURL(esbuildPath).href);
  console.log(`gen-fields: using esbuild from ${base}`);

  const dir = await mkdtemp(join(tmpdir(), "yueliao-gen-fields-"));
  const bundlePath = join(dir, "actions.bundle.mjs");
  try {
    await build({
      entryPoints: [actionsPath],
      bundle: true,
      format: "esm",
      platform: "node",
      target: "es2022",
      outfile: bundlePath,
      logLevel: "warning",
    });
    const mod = await import(pathToFileURL(bundlePath).href);
    const actions = mod.Actions;
    if (!actions || typeof actions !== "object") {
      throw new Error("bundled actions.ts did not export an `Actions` object");
    }
    const fields = {};
    for (const [name, action] of Object.entries(actions)) {
      fields[name] = describeRequest(action.request);
    }
    const output = render(fields);
    const existing = await readFile(outPath, "utf8").catch(() => null);
    if (existing === output) {
      console.log(
        `gen-fields: ${Object.keys(fields).length} actions — ${outPath} matches the regenerated output byte-for-byte, no write needed.`,
      );
      return;
    }
    if (checkOnly) {
      console.log(
        `gen-fields: ${Object.keys(fields).length} actions — ${outPath} DIFFERS from the regenerated output (--check: not writing).`,
      );
      process.exitCode = 1;
      return;
    }
    await writeFile(outPath, output, "utf8");
    console.log(
      `gen-fields: ${Object.keys(fields).length} actions — wrote ${outPath} (regenerated output differed from the committed file).`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

await main();
