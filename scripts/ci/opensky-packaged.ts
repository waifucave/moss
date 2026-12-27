// Stage just the computer-use plugin with the shipping builder. The two
// desktop builds take this same tree from out/plugins. Check what each
// packaged app actually contains, then load the engine's verified copy.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { measureBundledTree } from "../../packages/core/src/bundled-plugins-dir";
import { stageBundledPlugins } from "../../packages/core/src/registry/bundled-stage";
import { buildPluginForShipping, hostShipTarget, type ShipTarget } from "../../packages/core/src/registry/ship";
import { manifestDifferences, STAGED_PLUGINS } from "../release/bundled-plugins";
import { declaredFor, stagePluginArtifacts } from "../release/plugin-staging";

const root = resolve(import.meta.dir, "../..");
const desktop = join(root, "apps/desktop");
const stage = join(desktop, STAGED_PLUGINS);
const files = ["pointer", "pointer-art", "pointer-glass", "pointer-color", "pointer-motion"];
const source = join(root, "plugins/moss");
const unit = (target: ShipTarget) => target === "darwin-arm64" ? "opensky" : "opensky-browser";

async function ship(target: ShipTarget, dest: string, from?: string): Promise<void> {
  const temp = mkdtempSync(join(tmpdir(), "screen-ship-"));
  try {
    const tree = join(temp, "moss"), child = join("plugins", unit(target));
    mkdirSync(join(tree, child), { recursive: true });
    for (const rel of ["moss.json", "moss.placed.json", join(child,"moss.json"), join(child,"moss.build.json"),
      join(child, target === "darwin-arm64" ? "bin" : "launcher")]) {
      cpSync(join(source, rel), join(tree, rel), { recursive:true });
    }
    const decl = declaredFor(tree, target).flatMap((u) => u.fetches);
    assert.equal(decl.length, 1);
    const pin = decl[0]!;
    assert.equal(pin.into, "runtime");
    // A local preflight reads the pinned commit from an existing checkout.
    // CI always verifies the public source archive using the release path.
    if (from) {
      const fetched = spawnSync(process.execPath, [join(source,child,"scripts/fetch-runtime.ts"), "--from", from], { stdio:"inherit" });
      assert.equal(fetched.status,0,"could not stage the pinned checkout");
      cpSync(join(source,child,pin.into),join(tree,child,pin.into),{recursive:true});
    }
    const staged = from ? [{ folder: "plugins/" + unit(target) + "/runtime", kind: "fetch" as const }]
      : (await stagePluginArtifacts(tree, target, { log: console.log })).staged;
    const shipped = await buildPluginForShipping(tree, {
      target, bundled: true, out: join(dest,"moss"), staged, include: (file) => !file.endsWith("moss.build.json"),
    });
    for (const file of files) assert.ok(shipped.files.includes("plugins/" + unit(target) + "/runtime/src/" + file + ".mjs"), file);
    console.log("Shipped", target, pin.url, pin.sha256, shipped.files.length, "files");
  } finally { rmSync(temp, {recursive:true, force:true}); }
}

async function verify(app: string, target: ShipTarget): Promise<void> {
  const dir = target === "windows-x64" ? "win-unpacked" : "linux-unpacked";
  const packed = join(root, "apps", app, "out/dist", dir, "resources");
  const plugins = join(packed, "plugins");
  assert.ok(existsSync(join(packed,"app.asar")), "expected a packaged app");
  const manifest = measureBundledTree(stage);
  assert.deepEqual(manifestDifferences(manifest, measureBundledTree(plugins)), []);
  const temp = mkdtempSync(join(tmpdir(), "screen-unpack-"));
  try {
    const verified = stageBundledPlugins({ root: plugins, manifest, out: join(temp,"checked") });
    assert.deepEqual(verified.refused, []);
    assert.deepEqual(verified.staged, ["moss"]);
    const plugin = join(verified.dir!, "moss/plugins", unit(target));
    const runtime = join(plugin, "runtime");
    for (const file of files) assert.ok(existsSync(join(runtime, "src", file+".mjs")), file);
    for (const driver of target === "windows-x64" ? ["windows/driver.cs","windows/driver.ps1"] : ["linux/driver.py"]) {
      assert.ok(existsSync(join(runtime, "drivers", driver)), driver);
    }
    const art = await import(pathToFileURL(join(runtime, "src/pointer-art.mjs")).href);
    for (const color of ["#1767D2", "#EC421E", "#141414", "#FAFAFA"]) {
      const images: string[] = art.paintings(color);
      for (const [i,width] of [32,64,96].entries()) assert.equal(Buffer.from(images[i*5]!, "base64").readUInt32BE(16),width);
    }
    const server = JSON.parse(readFileSync(join(plugin,"moss.json"),"utf8")).contributes.mcpServers.opensky;
    const args = server.args.map((arg: string) => arg.replace("${plugin}",plugin));
    const cli = spawnSync(process.execPath, [args[0],"--help"], {cwd:temp,encoding:"utf8",timeout:20_000});
    assert.equal(cli.status,0,cli.stderr.slice(-600));
    assert.match(cli.stdout,/repl/);
    console.log(app, target, "packaged launcher found OpenSky, its driver and the 1x, 2x and 3x pointer paintings");
  } finally { rmSync(temp, {recursive:true, force:true}); }
}

if (import.meta.main) {
  const [mode, checkout, out] = process.argv.slice(2);
  const target = hostShipTarget();
  if (!target) throw new Error("No shipping target for this computer");
  if (mode === "--from" && checkout && out && !process.env.GITHUB_ACTIONS) {
    for (const t of ["darwin-arm64","linux-arm64","linux-x64","windows-x64"] as const) await ship(t,join(out,t),checkout);
  } else if (mode === "stage" && process.env.GITHUB_ACTIONS === "true") {
    await ship(target,stage);
    if (target === "linux-x64") await ship("linux-arm64",join(process.env.RUNNER_TEMP!, "linux-arm64"));
  } else if (mode === "verify" && process.env.GITHUB_ACTIONS === "true") {
    for (const app of ["desktop","moss"]) await verify(app,target);
  } else throw new Error("Use stage or verify on a runner, or --from <OpenSky checkout> <empty folder> locally");
}
