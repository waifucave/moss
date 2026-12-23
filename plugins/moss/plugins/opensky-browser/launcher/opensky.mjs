// OpenSky's MCP server in MOSS mode on Linux and Windows, from this plugin's runtime folder
// (scripts/fetch-runtime.ts), run by MOSS's own Bun (the manifest names `bun` as the command, and
// the engine puts its Bun first on the PATH). The runtime is loaded in this process — never spawned
// as a child — so ending this process (the engine stop) ends the server with it, on every platform,
// and nothing is left running. This folder ships as it is (the manifest's `botCode`), so the load
// below is the runtime's own work, as the runtime's computed loads are.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "runtime", "src", "cli.mjs");
if (!existsSync(cli)) {
  console.error("OpenSky's runtime is not installed in this build");
  process.exit(1);
}
await import(pathToFileURL(cli).href);
