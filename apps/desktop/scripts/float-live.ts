// The floating picture as a real window on a runner's screen (.github/workflows/pictures-code.yml, `floating_only`): builds float-live-main.ts and
// runs it with Electron on the build in out/. It opens windows, so a GitHub-hosted runner only, never someone's screen.
//
//   bun scripts/float-live.ts   (after `bun run build`)
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") {
  console.error("float: it opens windows on the screen: a GitHub-hosted runner only");
  process.exit(2);
}
const root = join(import.meta.dir, ".."), dir = mkdtempSync(join(tmpdir(), "moss-float-"));
const built = await Bun.build({ entrypoints: [join(import.meta.dir, "float-live-main.ts")], outdir: dir, target: "node", format: "esm", external: ["electron"], naming: "main.mjs", ...{ macros: false } });
if (!built.success) throw new Error(built.logs.map(String).join("\n"));
const electron = createRequire(join(root, "package.json"))("electron") as string;
const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, "--use-mock-keychain", ...(process.platform === "linux" ? ["--no-sandbox"] : []), join(dir, "main.mjs")], {
  stdio: "inherit", timeout: 120_000,
  env: { ...process.env, FLOAT_BUILT: join(root, "out"), FLOAT_TOOLS: import.meta.dir, PICTURES_OUT: process.env.PICTURES_OUT ?? join(root, ".pictures-out") },
});
rmSync(dir, { recursive: true, force: true });
process.exit(r.status ?? 1);
