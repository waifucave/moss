// A program MOSS's build stages for a plugin (`downloads.program("staged:<folder>", …)`): the plugin's own process, in the real
// plugin host and under its fence, runs it where the build's copy keeps it, without the engine copying it at a start. A file that
// isn't what the build measured is refused. A small shell script stands in for the program. Temp homes only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { measureBundledTree } from "../../bundled-plugins-dir";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { startPluginHost } from "../daemon-host";

const USER: Caller = { kind: "user", client: "app" };
const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

describe.skipIf(process.platform === "win32")("a program the build stages, run by the plugin's own process", () => {
  test("runs from the build's copy, which no start copies; one the build doesn't have, and one changed since, are refused", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-staged-program-")));
    temps.push(home);
    const src = join(home, "bin", "plugins"), draw = join(src, "draw"), tool = join(draw, "editors", "draw-cli");
    mkdirSync(join(draw, "host"), { recursive: true });
    mkdirSync(tool, { recursive: true });
    writeFileSync(join(draw, "moss.json"), JSON.stringify({ manifest: 1, id: "draw", name: "Draw", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js", runtime: "bun", process: "own", programs: { picks: "files" } } }));
    writeFileSync(join(draw, "moss.placed.json"), JSON.stringify({ placed: ["editors/draw-cli"] }));
    writeFileSync(join(draw, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(draw, "host", "index.js"), `let api; export const start = (a) => { api = a; };
export const run = async ({ folder, name }) => {
  const { path, dir } = await api.downloads.program(folder, name);
  const r = Bun.spawnSync([path, "a line"], { stdout: "pipe", stderr: "pipe" });
  return { path, dir, code: r.exitCode, out: r.stdout.toString() };
};
`);
    writeFileSync(join(tool, "draw-cli"), "#!/bin/sh\necho \"drew $1\"\n", { mode: 0o755 });
    const staged = stageBundledPlugins({ root: src, manifest: measureBundledTree(src), out: stagedBundledDir(home) }), secrets = new MemorySecretStore();
    expect(existsSync(join(staged.dir!, "draw", "editors"))).toBe(false);
    const opened = await openPluginRegistry({ mossHome: home, os: process.platform === "darwin" ? "macos" : "linux", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [staged.dir!], settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests, bundledStagedDir: staged.dir!, bundledInPlace: staged.inPlace, log: () => undefined });
    try {
      const run = (folder: string, name: string) => ph.host.invoke<{ path: string; dir: string; code: number; out: string }>({ pluginId: "draw", handler: "run", args: { folder, name }, caller: USER });
      expect(await run("staged:editors/draw-cli", "draw-cli")).toEqual({ path: join(tool, "draw-cli"), dir: tool, code: 0, out: "drew a line\n" });
      await expect(run("staged:editors/other-cli", "other-cli")).rejects.toThrow("isn't a file MOSS's build staged");
      await expect(run("staged:../draw/editors/draw-cli", "draw-cli")).rejects.toThrow("a plain path from the tree's top folder");
      writeFileSync(join(tool, "draw-cli"), "#!/bin/sh\necho another\n", { mode: 0o755 });
      await expect(run("staged:editors/draw-cli", "draw-cli")).rejects.toThrow("was changed after MOSS staged it");
    } finally {
      await ph.close();
      opened.close();
    }
  }, 60_000);
});
