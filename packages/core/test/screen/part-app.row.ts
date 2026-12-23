// A CI-only row (.github/workflows/spike-screen.yml, the macOS "app" job): MOSS Screen built as a release builds it, with the plugins' parts in it, and
// each part started as the engine starts it: through the supervisor of the plugins' helpers and Launch Services, from the plugin's own manifest. It is not
// a test file: the suites never run it.
//
//   bun packages/core/test/screen/part-app.row.ts <folder for the app>
//
// It shows: the part comes up with its pid and its socket and answers there; macOS calls it MOSS Screen; the engine's screen helper, which runs from the
// same app at the same time, stays when the part is stopped; a name the app has no part of ends at once. A runner's macOS gives an app started this way
// nothing, so what the part does with the permissions is not shown (printed, not judged).
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildScreenApp } from "../../../../scripts/bundled-binaries";
import { screenParts } from "../../../../scripts/screen-parts";
import type { PluginRecord } from "../../src/contracts/plugin-registry";
import { SPAWN_TRAMPOLINE_SOURCE } from "../../src/registry/plugin-fence";
import { imageInApp, PluginHelpers, realHelperWorld } from "../../src/registry/plugin-helper";
import { HelperClient } from "../../src/screen/helper";
import { spawnHelperProcess } from "../../src/screen/process";

const runner = process.env.SCREEN_RUNNER ?? "local";
const row = (name: string, value: string | number | boolean): void => console.log(`[screen] ${runner} ${name}=${value}`);
if (process.env.CI !== "true" || process.argv[2] === undefined) {
  console.error("part-app.row.ts starts real programs: it runs on a runner only, with a folder for the app");
  process.exit(2);
}
let failed = false;
const check = (name: string, ok: boolean): void => {
  row(name, ok);
  if (!ok) failed = true;
};

const root = resolve(import.meta.dir, "..", "..", "..", "..");
const out = resolve(process.argv[2]);
mkdirSync(out, { recursive: true });
// A short home: a socket's path has a limit.
const home = realpathSync(mkdtempSync("/private/tmp/mp-"));
let client: HelperClient | undefined;
try {
  const parts = await screenParts(root, { log: console.log });
  const app = join(realpathSync(out), "MOSS Screen.app");
  const built = buildScreenApp({ root, out: app, version: readFileSync(join(root, "VERSION"), "utf8").trim(), kind: "dist", parts });
  check("part_app_built", built.ok);
  if (built.ok) row("part_app_holds_builder_path", built.holdsBuilderPath);
  const exe = join(app, "Contents", "MacOS", "moss-screen");
  check("part_unknown_name_ends", Bun.spawnSync([exe, "--part", "none"], { stdin: "ignore" }).exitCode === 64);

  // The engine's own screen helper, from the same app.
  const trampoline = join(home, "spawn.mjs");
  writeFileSync(trampoline, SPAWN_TRAMPOLINE_SOURCE);
  let gone = false;
  client = new HelperClient((io) => spawnHelperProcess(exe, io, { bun: process.execPath, trampoline }), { video: () => {}, event: () => {}, closed: () => { gone = true; } });
  await client.ready();

  const folder = join(root, "plugins", "moss", "plugins", "opensky");
  const id = "moss/opensky";
  const record = { id, parent: "moss", source: "bundled", folder, enabled: true, state: "running", treeHash: "t", manifest: JSON.parse(readFileSync(join(folder, "moss.json"), "utf8")) } as unknown as PluginRecord;
  const helpers = new PluginHelpers({ home, registry: { get: (x) => (x === id ? record : undefined), watch: () => () => {} }, app: { path: () => app, allowed: async () => true, watch: () => () => {} }, log: (l) => console.log(l.replaceAll(home, "<home>")) });
  const t = Date.now();
  const access = helpers.access(id)!;
  const lease = access.acquire();
  check("part_started", await lease.ready);
  row("part_start_ms", Date.now() - t);
  const pid = helpers.pidOf(id);
  check("part_runs_from_the_app", pid !== undefined && imageInApp(realHelperWorld.image(pid), app));
  if (pid !== undefined) {
    const info = Bun.spawnSync(["/usr/bin/lsappinfo", "info", "-only", "bundleid", "-app", String(pid)]).stdout.toString().trim();
    row("part_known_as", info);
  }
  const reply = await new Promise<string>((done) => {
    let text = "";
    const over = setTimeout(() => done(text), 20_000);
    void Bun.connect({ unix: access.socket, socket: {
      open(s) { s.write(`${JSON.stringify({ id: "1", cmd: "ping", prompt: false })}\n`); },
      data(s, d) { text += d.toString(); if (text.includes("\n")) { clearTimeout(over); s.end(); done(text); } },
    } }).catch((e: Error) => { clearTimeout(over); done(e.message); });
  });
  row("part_ping", reply.trim().slice(0, 300));
  check("part_answers", /"platform":\s*"macos"/.test(reply));
  lease.release();
  for (let i = 0; i < 160 && pid !== undefined && realHelperWorld.alive(pid); i++) await Bun.sleep(50);
  check("part_stopped", pid !== undefined && !realHelperWorld.alive(pid));
  await client.permissions();
  check("screen_helper_stayed", !gone);
  helpers.close();
} catch (e) {
  row("part_error", e instanceof Error ? e.message : String(e));
  failed = true;
} finally {
  client?.shutdown();
  rmSync(home, { recursive: true, force: true });
}
row("part_result", failed ? "fail" : "pass");
process.exit(failed ? 1 : 0);
