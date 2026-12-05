// The smoke suite starts its own loopback server and temporary DB.
// Never accept a caller-supplied URL: the regression suite performs writes.
if (process.argv.length > 2) {
  console.error("Run npm run test:smoke without arguments; the test always uses an isolated temporary database.");
  process.exitCode = 2;
} else {
  await import(new URL("../test/account-isolation.smoke.mjs", import.meta.url).href);
}
