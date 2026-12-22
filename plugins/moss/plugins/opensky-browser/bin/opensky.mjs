// OpenSky's MCP server in browser-only MOSS mode, from this plugin's runtime folder
// (scripts/fetch-runtime.ts), run by MOSS's own Bun (the manifest names `bun` as the command, and
// the engine puts its Bun first on the PATH). The runtime is spawned, not imported, so this file
// stays a tiny launcher on every platform, Windows included.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "runtime", "src", "cli.mjs");
if (!existsSync(cli)) {
  console.error("OpenSky's runtime is not installed in this build");
  process.exit(1);
}
const child = Bun.spawn([process.execPath, cli, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
process.exit(await child.exited);
