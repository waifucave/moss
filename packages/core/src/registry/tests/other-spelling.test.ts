import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import { builtCopy } from "../../approvals/bundled-tools";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { resolveStagedProgram, resolveStagedProgramAsync } from "../../plugin-host/api/outside";
import { startPluginHost } from "../../plugin-host/daemon-host";
import { stageBundledPluginsAsync, stagedBotChoice, stagedBundledDir } from "../bundled-stage";
import { openPluginRegistry } from "../open";

// A MOSS home whose path has another spelling than its real one: on Windows a short name (`RUNNER~1` for `runneradmin`), elsewhere a
// link; and on Windows the same path in other capitals. The build's own plugins are its own there too.
const SPELLINGS = process.platform === "win32" ? ["a short name", "other capitals"] as const : ["a link"] as const;
type Spelling = "a short name" | "other capitals" | "a link";
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function homeByAnotherName(by: Spelling): string {
  const at = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-spelling-")));
  made.push(at);
  const long = join(at, "a-home-with-a-long-name");
  mkdirSync(long);
  if (by === "other capitals") return join(at.toLowerCase(), "A-HOME-WITH-A-LONG-NAME");
  if (by === "a link") {
    symlinkSync(long, join(at, "short"));
    return join(at, "short");
  }
  const r = spawnSync("cmd.exe", ["/d", "/c", `for %I in ("${long}") do @echo %~snxI`], { encoding: "utf8", windowsVerbatimArguments: true });
  const short = r.stdout.trim();
  if (short === "" || short === basename(long)) throw new Error("this volume makes no short names, so these rows can't run on it");
  return join(at, short);
}

async function staged(by: Spelling) {
  const home = homeByAnotherName(by), root = join(home, "resources", "plugins"), tree = join(root, "ledger");
  for (const d of ["host", "bin/tool", "bin/there"]) mkdirSync(join(tree, d), { recursive: true });
  writeFileSync(join(tree, "moss.json"), JSON.stringify({ manifest: 1, id: "ledger", name: "Ledger", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js" }, contributes: { bot: { model: { default: "their-model" } } } }));
  writeFileSync(join(tree, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(tree, "host", "index.js"), `export const total = async () => (await import("./lib.js")).total();\n`);
  writeFileSync(join(tree, "host", "lib.js"), "export const total = () => 42;\n");
  writeFileSync(join(tree, "bin", "tool", "tool.bin"), "a tool");
  writeFileSync(join(tree, "bin", "there", "there.bin"), "one used in place");
  writeFileSync(join(tree, "moss.placed.json"), JSON.stringify({ placed: ["bin/there"] }));
  const r = await stageBundledPluginsAsync({ root, manifest: measureBundledTree(root), out: stagedBundledDir(home) });
  expect([r.staged, r.refused]).toEqual([["ledger"], []]);
  return { home, r, copy: { dir: r.dir!, digests: r.digests } };
}

for (const by of SPELLINGS) describe(`a MOSS home by another spelling of its path: ${by}`, () => {
  test("a plugin of the build is known as the build's: its manifest, what it chose for its bot, and its programs, copied or used in place", async () => {
    const { r, copy } = await staged(by);
    const folder = join(r.dir!, "ledger");
    const built = builtCopy({ record: () => ({ source: "bundled", folder }), staged: copy });
    expect(built("ledger")).toBe(true);
    expect(stagedBotChoice({ folder, stagedDir: r.dir!, digests: r.digests })).toEqual({ model: "their-model" });
    const programs = { ...copy, inPlace: r.inPlace, built };
    for (const rel of ["bin/tool/tool.bin", "bin/there/there.bin"]) {
      expect(resolveStagedProgram(`staged:${rel}`, rel, "ledger", programs).endsWith(basename(rel))).toBe(true);
      expect((await resolveStagedProgramAsync(`staged:${rel}`, rel, "ledger", programs)).endsWith(basename(rel))).toBe(true);
    }
  });

  test("its host half starts and loads its own modules", async () => {
    const { home, r } = await staged(by);
    const broker = new FakeApprovalBroker({ clock: new FakeClock() }), secrets = new MemorySecretStore();
    mkdirSync(join(home, "plugins"), { recursive: true });
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, bundledDirs: [r.dir!], settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: r.digests });
    try {
      expect(await ph.host.invoke({ pluginId: "ledger", handler: "total", args: null, caller: { kind: "user", client: "app" } })).toBe(42);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 60_000);
});
