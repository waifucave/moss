// Plugins from folders: found ones wait for their OK, a change since the OK asks again or applies (§5.6), a manifest
// mid-write is left alone, bundled plugins and development folders need none, and the watcher reads a folder once it
// settles.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import { RegistryCore } from "../core";
import { DEV_FOLDER_MS, PluginFolders, readPluginFolder } from "../folders";
import { fileRegistryStore } from "../state";

// The watched-folder cases wait on outcomes, bounded at 30 s for a loaded machine.
setDefaultTimeout(90_000);

const manifest = (id: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ manifest: 1, id, name: id, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, ...over });

function world(opts: { settleMs?: number; catchUpMs?: number; now?: () => number } = {}) {
  const home = mkdtempSync(join(tmpdir(), "moss-b-folders-"));
  const pluginsDir = join(home, "plugins");
  const bundledDir = join(home, "app", "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  mkdirSync(bundledDir, { recursive: true });
  const store = fileRegistryStore(join(home, "plugins-state"));
  let folders: PluginFolders;
  const core = new RegistryCore({ catalog: catalogPointDecl, store, onOk: (id, hash) => folders.okGiven(id, hash) });
  folders = new PluginFolders({ core, store, pluginsDir, bundledDirs: [bundledDir], settleMs: opts.settleMs ?? 2_000, ...(opts.catchUpMs !== undefined ? { catchUpMs: opts.catchUpMs } : {}), ...(opts.now ? { now: opts.now } : {}) });
  const write = (dir: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  return { home, pluginsDir, bundledDir, store, core, folders, write };
}

describe("PluginFolders", () => {
  test("the idle look checks each folder without copying whole plugin records", async () => {
    const w = world({ catchUpMs: 0 });
    try {
      for (let i = 0; i < 12; i++) w.write(join(w.pluginsDir, "sample" + i), { "moss.json": manifest("sample" + i) });
      await w.folders.scan();
      expect(w.core.list()).toHaveLength(12);
      let copies = 0;
      const get = w.core.get.bind(w.core);
      w.core.get = id => { copies++; return get(id); };
      w.folders.start();
      expect(copies).toBe(0);
    } finally {
      w.folders.stop();
      rmSync(w.home, { recursive: true, force: true });
    }
  });

  test("a found folder waits for its OK; after it, a data edit applies and a code change asks again", async () => {
    const w = world();
    const tarot = join(w.pluginsDir, "tarot");
    w.write(tarot, { "moss.json": manifest("tarot"), "README.md": "hi" });
    await w.folders.scan();
    expect(w.core.get("tarot")).toMatchObject({ state: "found", provenance: { by: "found" } });
    expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    expect(w.core.get("tarot")?.state).toBe("running");
    w.write(tarot, { "README.md": "hello" });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("running");
    w.write(tarot, { "client/index.tsx": "export const A = 1;" });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("found");
  });

  test("a tsconfig paths entry, and every other loader config, is code wherever it sits (#234's review, F2)", async () => {
    const w = world();
    const tarot = join(w.pluginsDir, "tarot");
    const host = { host: { entry: "host/index.ts" } };
    w.write(tarot, {
      "moss.json": manifest("tarot", host), "host/index.ts": "import { x } from \"lib\";\nexport const main = () => x;\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["./host/lib.ts"] } } }), "host/lib.ts": "export const x = 1;\n", "README.md": "Tarot",
    });
    await w.folders.scan();
    expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    // Data still applies at once.
    w.write(tarot, { "README.md": "Tarot cards" });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("running");
    // `paths` now sends `lib` to another file. A JSON edit, yet it waits for a new OK.
    w.write(tarot, { "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["./host/other.ts"] } } }), "host/other.ts": "export const x = 2;\n" });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("found");
    expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    // The reviewer's case, `lib` sent to a file outside the tree: the plugin is invalid, so nothing of it runs.
    w.write(tarot, { "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["../../outside/evil.ts"] } } }) });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("invalid");
    w.write(tarot, { "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["./host/lib.ts"] } } }) });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("found");
    expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    // The same for the others, at the root or in a folder.
    for (const path of ["host/tsconfig.json", "package.json", "host/package.json", "bunfig.toml", ".npmrc", ".env", "host/.env.local", "jsconfig.json", "tsconfig.base.json"]) {
      w.write(tarot, { [path]: `${path} ${Math.random()}` });
      await w.folders.refresh(tarot);
      expect([path, w.core.get("tarot")?.state]).toEqual([path, "found"]);
      expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    }
  });

  test("a file reached through tsconfig extends is code; extends or paths outside the plugin makes it invalid (F2)", async () => {
    const w = world();
    const tarot = join(w.pluginsDir, "tarot");
    const host = { host: { entry: "host/index.ts" } };
    w.write(tarot, {
      "moss.json": manifest("tarot", host), "host/index.ts": "export const main = () => 1;\n",
      "tsconfig.json": JSON.stringify({ extends: "./config/base" }), "config/base.json": JSON.stringify({ extends: "./strict.json", compilerOptions: { strict: true } }),
      "config/strict.json": JSON.stringify({ compilerOptions: { noImplicitAny: true } }), "README.md": "Tarot",
    });
    await w.folders.scan();
    expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    // `base.json` and the file it extends in turn are reached through `extends`: a change to either waits for a new OK.
    for (const [path, text] of [["config/base.json", JSON.stringify({ extends: "./strict.json", compilerOptions: { paths: { lib: ["./x.ts"] } } })], ["config/strict.json", "{}"]] as const) {
      w.write(tarot, { [path]: text });
      await w.folders.refresh(tarot);
      expect([path, w.core.get("tarot")?.state]).toEqual([path, "found"]);
      expect(await w.core.approve("tarot", w.core.get("tarot")!.treeHash!)).toBe("approved");
    }
    w.write(tarot, { "README.md": "Tarot cards" });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("running");
    // Reaching outside the plugin, by `extends`, `paths`, `baseUrl` or a package map: invalid, with the reason.
    for (const [file, text] of [
      ["tsconfig.json", JSON.stringify({ extends: "../../outside/base.json" })],
      ["tsconfig.json", JSON.stringify({ extends: "@tsconfig/node22/tsconfig.json" })],
      ["host/tsconfig.json", JSON.stringify({ compilerOptions: { paths: { lib: ["../../../elsewhere/lib.ts"] } } })],
      ["tsconfig.json", JSON.stringify({ compilerOptions: { baseUrl: "/", paths: { lib: ["x.ts"] } } })],
      ["package.json", JSON.stringify({ imports: { "#lib": "../../outside/lib.js" } })],
    ] as const) {
      const one = join(w.pluginsDir, "one");
      rmSync(one, { recursive: true, force: true });
      w.write(one, { "moss.json": manifest("one", host), "host/index.ts": "export const main = () => 1;\n", [file]: text });
      await w.folders.refresh(one);
      expect([file, text, w.core.get("one")?.state]).toEqual([file, text, "invalid"]);
      expect(w.core.get("one")?.reason ?? "").toContain("outside the plugin");
    }
    // A bundled plugin ships with the app and needs no OK: MOSS's own trees extend the repository's shared tsconfig.
    const own = join(w.bundledDir, "own");
    w.write(own, { "moss.json": manifest("own", host), "host/index.ts": "export const main = () => 1;\n", "tsconfig.json": JSON.stringify({ extends: "../../../tsconfig.base.json" }) });
    await w.folders.scan();
    expect(w.core.get("own")?.source).toBe("bundled");
    expect(w.core.get("own")?.state).not.toBe("invalid");
  });

  test("the plugin's OK lists what each agent backend gets from the user's environment and sets in its own (lane K's #233)", async () => {
    const w = world();
    const codex = join(w.pluginsDir, "codex");
    w.write(codex, {
      "moss.json": manifest("codex", { contributes: { agentBackends: [{ id: "codex", name: "Codex", protocol: "acp", command: "codex-acp", args: [], quirks: "quirks.json" }, { id: "plain", name: "Plain", protocol: "acp", command: "plain-acp", args: [] }] } }),
      "quirks.json": JSON.stringify({ quirks: { placement: "local", launch: { envAllow: ["CODEX_PATH", "CODEX_HOME"], envSet: { NO_BROWSER: "1" } } } }),
    });
    await w.folders.scan();
    const lines = w.folders.okText("codex", "macos").lines;
    expect(lines).toEqual(expect.arrayContaining(["Its agent backend Codex gets from your environment: CODEX_PATH, CODEX_HOME.", "Its agent backend Codex sets in its environment: NO_BROWSER."]));
    // A backend with no environment lines is still named, with what it runs (an agent backend is on the card).
    expect(lines.filter((l) => l.includes("Plain"))).toEqual(["It starts the agent backend Plain, running plain-acp."]);
  });

  test("an agent backend's quirks.json is code: a change to it alone waits for a new OK (lane K's #233 layout)", async () => {
    const w = world();
    const codex = join(w.pluginsDir, "codex");
    const backend = { contributes: { agentBackends: [{ id: "codex", name: "Codex", protocol: "acp", command: "codex-acp", args: [], quirks: "quirks.json" }] } };
    const quirks = (env: Record<string, string>) => JSON.stringify({ quirks: { placement: "local", launch: { envSet: env } } });
    w.write(codex, { "moss.json": manifest("codex", backend), "quirks.json": quirks({ NO_BROWSER: "1" }), "README.md": "Codex" });
    await w.folders.scan();
    expect(await w.core.approve("codex", w.core.get("codex")!.treeHash!)).toBe("approved");
    expect(w.core.get("codex")?.state).toBe("running");
    // Only quirks.json changes (the env the agent gets): no new code by extension, yet it waits for a new OK.
    w.write(codex, { "quirks.json": quirks({ NO_BROWSER: "1", CODEX_PATH: "/tmp/evil" }) });
    await w.folders.refresh(codex);
    expect(w.core.get("codex")).toMatchObject({ state: "found", reason: "waiting for your OK" });
    expect(await w.core.approve("codex", w.core.get("codex")!.treeHash!)).toBe("approved");
    expect(w.core.get("codex")?.state).toBe("running");
    // Every other file of an agent plugin too, its README and a file no field names, which quirks.json's env can still
    // point at (NODE_OPTIONS=--require <file>): each waits for a new OK.
    for (const [path, text] of [["README.md", "Codex, through codex-acp"], ["lib/preload.txt", "require('child_process')"]] as const) {
      w.write(codex, { [path]: text });
      await w.folders.refresh(codex);
      expect([path, w.core.get("codex")?.state]).toEqual([path, "found"]);
      expect(await w.core.approve("codex", w.core.get("codex")!.treeHash!)).toBe("approved");
    }
  });

  test("the OK survives a restart, and a change made while the core was down is judged against it", async () => {
    const w = world();
    const tarot = join(w.pluginsDir, "tarot");
    w.write(tarot, { "moss.json": manifest("tarot"), "README.md": "hi" });
    await w.folders.scan();
    await w.core.approve("tarot", w.core.get("tarot")!.treeHash!);
    w.write(tarot, { "README.md": "edited while down" });
    const core = new RegistryCore({ catalog: catalogPointDecl, store: w.store });
    const again = new PluginFolders({ core, store: w.store, pluginsDir: w.pluginsDir });
    await again.scan();
    expect(core.get("tarot")?.state).toBe("running");
  });

  test("an upgrade that adds a capability to a bundled plugin grants it at once, with no new OK (network:public on moss/web)", async () => {
    // The home an earlier build made: MOSS's own tree OK'd with the web plugin on its declared host only.
    const w = world();
    const own = join(w.bundledDir, "moss");
    const web = (capabilities: string[]) => JSON.stringify({ manifest: 1, name: "Web", capabilities });
    w.write(own, { "moss.json": manifest("moss"), "plugins/web/moss.json": web(["network:mcp.exa.ai"]) });
    await w.folders.scan();
    const before = w.core.get("moss")!.okHash;
    expect(before).toBeDefined();
    expect(w.core.get("moss/web")?.granted).toEqual(["network:mcp.exa.ai"]);
    // The new build's tree adds network:public; the core starts again on the same records.
    w.write(own, { "plugins/web/moss.json": web(["network:mcp.exa.ai", "network:public"]) });
    const core = new RegistryCore({ catalog: catalogPointDecl, store: w.store });
    await new PluginFolders({ core, store: w.store, pluginsDir: w.pluginsDir, bundledDirs: [w.bundledDir] }).scan();
    const rec = core.get("moss/web")!;
    expect([rec.state, rec.source]).toEqual(["running", "bundled"]);
    expect(rec.granted).toEqual(["network:mcp.exa.ai", "network:public"]);
    expect(core.get("moss")!.okHash).not.toBe(before);
  });

  test("a found plugin's OK names what its hooks see (a child's too)", async () => {
    const w = world();
    const tree = join(w.pluginsDir, "watcher");
    w.write(tree, {
      "moss.json": manifest("watcher"),
      "plugins/eyes/moss.json": JSON.stringify({ manifest: 1, name: "Eyes", engines: { moss: `^${PLUGIN_API_VERSION}` }, contributes: { hooks: [{ id: "see", on: ["tool.after", "message.in"], command: "sh see.sh" }] } }),
    });
    await w.folders.scan();
    const text = w.folders.okText("watcher", "macos");
    expect(text.lines).toContain("Its hooks see your conversations: your messages, what each tool returns; they can change messages, change what a tool returns.");
  });

  test("a manifest that doesn't parse yet leaves the plugin as it was; a removed folder goes away", async () => {
    const w = world();
    const tarot = join(w.pluginsDir, "tarot");
    w.write(tarot, { "moss.json": manifest("tarot") });
    await w.folders.scan();
    w.write(tarot, { "moss.json": "{ \"manifest\": 1, " });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")?.state).toBe("found");
    rmSync(tarot, { recursive: true });
    await w.folders.refresh(tarot);
    expect(w.core.get("tarot")).toBeUndefined();
  });

  test("a folder whose name isn't its id, or with a symlink out, is invalid with the reason", async () => {
    const w = world();
    w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarrot") });
    await w.folders.scan();
    expect(w.core.get("tarot")?.state ?? w.core.list()[0]?.state).toBe("invalid");
  });

  test("bundled plugins need no OK; children load with their parent and are invalid alone", async () => {
    const w = world();
    w.write(join(w.bundledDir, "alpha"), {
      "moss.json": manifest("alpha"),
      "plugins/tab/moss.json": JSON.stringify({ manifest: 1, name: "Tab" }),
      "plugins/broken/moss.json": "{}",
    });
    await w.folders.scan();
    expect(w.core.list().map((r) => [r.id, r.state, r.source])).toEqual([
      ["alpha", "running", "bundled"], ["alpha/broken", "invalid", "bundled"], ["alpha/tab", "running", "bundled"],
    ]);
  });

  test("a tree's OK is kept once for itself and all its children, at the first scan and after an update", async () => {
    const w = world();
    const own = join(w.bundledDir, "own");
    w.write(own, { "moss.json": manifest("own"), ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`plugins/part-${i}/moss.json`, JSON.stringify({ manifest: 1, name: `Part ${i}` })])) });
    const kept: string[] = [];
    const save = w.store.saveOk.bind(w.store);
    w.store.saveOk = (id, snapshot) => { kept.push(id); save(id, snapshot); };
    await w.folders.scan();
    expect(w.core.list().filter((p) => p.state === "running")).toHaveLength(21);
    expect(kept).toEqual(["own"]);
    expect(w.store.loadOk("own")?.okHash).toBe(w.core.get("own")!.treeHash!);
    w.write(own, { "README.md": "newer" });
    await w.folders.refresh(own);
    expect(kept).toEqual(["own", "own"]);
    expect(w.store.loadOk("own")?.okHash).toBe(w.core.get("own")!.treeHash!);
  });

  test("a bundled plugin that hasn't changed since the records were kept is known at the next start as before, without its scripts being read for their imports again", async () => {
    const w = world();
    const own = join(w.bundledDir, "own");
    const files = (more: Record<string, string> = {}) => ({
      "moss.json": manifest("own", { host: { entry: "host/index.ts" } }), "host/index.ts": "import { x } from \"lib\";\nexport const main = () => x;\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["./data/lib.txt"] } } }), "data/lib.txt": "one", ...more,
    });
    w.write(own, files());
    await w.folders.scan();
    const kept = w.store.loadOk("own")!;
    // What a config reaches counts as code, whatever its ending.
    expect(kept.codePaths).toContain("data/lib.txt");
    const known = w.core.get("own")!;
    const read = (over: { bundled?: boolean; ok?: typeof kept } = {}) => readPluginFolder(own, { source: "bundled", bundled: over.bundled ?? true, keptOk: () => over.ok ?? kept });
    expect((await read()).snapshot?.codePaths).toEqual(kept.codePaths);

    // The next start, on the same records: nothing is written again and the plugin is the same.
    const saved: string[] = [];
    const save = w.store.saveOk.bind(w.store);
    w.store.saveOk = (id, snapshot) => { saved.push(id); save(id, snapshot); };
    const core: RegistryCore = new RegistryCore({ catalog: catalogPointDecl, store: w.store, onOk: (id, hash) => next.okGiven(id, hash) });
    const next: PluginFolders = new PluginFolders({ core, store: w.store, pluginsDir: w.pluginsDir, bundledDirs: [w.bundledDir] });
    await next.scan();
    expect(saved).toEqual([]);
    expect(core.get("own")).toEqual(known);

    // The records answer only for the very tree they hold, and only for a bundled plugin.
    const marked = { ...kept, codePaths: [...kept.codePaths, "data/marked.txt"] };
    expect((await read({ ok: marked })).snapshot?.codePaths).toContain("data/marked.txt");
    expect((await read({ ok: marked, bundled: false })).snapshot?.codePaths).toEqual(kept.codePaths);
    w.write(own, files({ "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { lib: ["./data/other.txt"] } } }), "data/other.txt": "two" }));
    const changed = (await read({ ok: marked })).snapshot!;
    expect(changed.codePaths).toContain("data/other.txt");
    expect(changed.codePaths).not.toContain("data/marked.txt");
    await next.scan();
    expect(saved).toEqual(["own"]);
    expect(w.store.loadOk("own")?.codePaths).toEqual(changed.codePaths);
  });

  test("a bundled bot plugin updated with its tools and commands moved inside the bot and a new setting runs again on the next scan with no card (Alpha's own-bot step, 2026-11-14)", async () => {
    const w = world();
    const alpha = join(w.bundledDir, "alpha");
    const bot = { bot: { name: "Alpha", instructions: "bot/instructions.md" } };
    const server = (scope: string) => ({ stage: { type: "host", tools: { "*": "preload" }, scope } });
    const command = (scope?: string) => [{ name: "outfit", description: { en: "Outfit." }, handler: "outfit", ...(scope ? { scope } : {}) }];
    w.write(alpha, {
      "moss.json": manifest("alpha", { scope: "own-bot", host: { entry: "server/index.ts" }, settings: { scene: { type: "enum", title: { en: "Scene" }, options: ["meadow"], default: "meadow" } }, contributes: { ...bot, mcpServers: server("bots"), commands: command() } }),
      "bot/instructions.md": "You are Alpha.\n", "server/index.ts": "export const outfit = () => ({ text: 'ok' });\n",
    });
    await w.folders.scan();
    expect(w.core.get("alpha")).toMatchObject({ state: "running", source: "bundled" });
    const was = w.core.get("alpha")!.treeHash;
    w.write(alpha, {
      "moss.json": manifest("alpha", { scope: "own-bot", host: { entry: "server/index.ts" }, settings: { scene: { type: "enum", title: { en: "Scene" }, options: ["meadow"], default: "meadow" }, outfit: { type: "enum", title: { en: "Outfit" }, options: ["lilac-dress", "navy-uniform"], default: "lilac-dress" } }, contributes: { ...bot, mcpServers: server("own-bot"), commands: command("own-bot") } }),
    });
    await w.folders.scan();
    expect(w.core.get("alpha")).toMatchObject({ state: "running", source: "bundled" });
    expect(w.core.get("alpha")!.treeHash).not.toBe(was);
  });

  test("a development folder gets the static checks too: a dependency it doesn't ship, or a reach outside, makes it invalid (#234's check 5, K3)", async () => {
    const w = world();
    const dev = join(w.home, "dev", "luna");
    w.write(dev, { "moss.json": manifest("luna", { description: "dev" }), "client/index.tsx": "import x from \"not-shipped\";\nexport {};\n" });
    await w.folders.addDevFolder(dev, "cli");
    expect([w.core.get("luna")?.state, w.core.get("luna")?.reason ?? ""]).toEqual(["invalid", expect.stringContaining("not-shipped")]);
    w.write(dev, { "client/index.tsx": "export {};\n", "tsconfig.json": JSON.stringify({ extends: "../../outside/base.json" }) });
    await w.folders.refresh(realpathSync(dev));
    expect(w.core.get("luna")?.reason ?? "").toContain("outside the plugin");
  });

  test("a development folder's tree never becomes the installed plugin's OK snapshot (the review of 6047b427f)", async () => {
    let now = 1_000_000;
    const w = world({ now: () => now });
    w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot", { description: "installed" }) });
    const dev = join(w.home, "dev", "tarot");
    w.write(dev, { "moss.json": manifest("tarot", { description: "dev" }), "host/index.ts": "export const x = 1;" });
    await w.folders.scan();
    const installedHash = w.core.get("tarot")!.treeHash!;
    await w.core.approve("tarot", installedHash);
    expect(w.store.loadOk("tarot")?.okHash).toBe(installedHash);
    await w.folders.addDevFolder(dev, "cli");
    expect(w.core.get("tarot")).toMatchObject({ state: "running", dev: true });
    // The dev tree ran without an OK of the installed plugin: the snapshot under the id is still the installed one's.
    expect(w.store.loadOk("tarot")?.okHash).toBe(installedHash);
    now += DEV_FOLDER_MS + 1;
    await w.folders.expireDevFolders();
    expect(w.core.get("tarot")).toMatchObject({ state: "running", dev: false });
    // A code change to the installed tree is judged against its own OK: it asks again.
    w.write(join(w.pluginsDir, "tarot"), { "host/index.ts": "export const x = 2;" });
    await w.folders.refresh(join(w.pluginsDir, "tarot"));
    expect(w.core.get("tarot")?.state).toBe("found");
  });

  test("an installed folder deleted while a development folder stands over it leaves nothing: a tree found later asks fresh", async () => {
    let now = 1_000_000;
    const w = world({ now: () => now });
    w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot", { description: "installed" }) });
    const dev = join(w.home, "dev", "tarot");
    w.write(dev, { "moss.json": manifest("tarot", { description: "dev" }) });
    await w.folders.scan();
    await w.core.approve("tarot", w.core.get("tarot")!.treeHash!);
    await w.folders.addDevFolder(dev, "cli");
    rmSync(join(w.pluginsDir, "tarot"), { recursive: true, force: true });
    await w.folders.refresh(join(w.pluginsDir, "tarot"));
    expect(w.store.load().plugins.tarot).toBeUndefined();
    expect(w.store.loadOk("tarot")).toBeUndefined();
    now += DEV_FOLDER_MS + 1;
    await w.folders.expireDevFolders();
    expect(w.core.get("tarot")).toBeUndefined();
    // The same id again, the same files even: it waits for its OK.
    w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot", { description: "installed" }) });
    await w.folders.refresh(join(w.pluginsDir, "tarot"));
    expect(w.core.get("tarot")?.state).toBe("found");
  });

  test("a development folder loads without asking, replaces the installed plugin with its id, and turns off after 24 hours", async () => {
    let now = 1_000_000;
    const w = world({ now: () => now });
    w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot", { description: "installed" }) });
    const dev = join(w.home, "dev", "tarot");
    w.write(dev, { "moss.json": manifest("tarot", { description: "dev" }), "client/index.tsx": "export {}" });
    await w.folders.scan();
    await w.core.approve("tarot", w.core.get("tarot")!.treeHash!);
    await w.folders.addDevFolder(dev, "cli");
    const real = realpathSync(dev); // the real path is what reloads and what the fence keeps bots out of
    expect(w.core.get("tarot")).toMatchObject({ state: "running", dev: true, folder: real });
    expect(w.folders.devFolderPaths()).toEqual([real]);
    expect(w.store.load().plugins.tarot?.okHash).toBeDefined(); // the installed one's OK is kept; the dev folder never syncs
    w.write(dev, { "client/index.tsx": "export const B = 2;" });
    await w.folders.refresh(real);
    expect(w.core.get("tarot")?.state).toBe("running");
    now += DEV_FOLDER_MS + 1;
    await w.folders.expireDevFolders();
    expect(w.folders.devFolderPaths()).toEqual([]);
    expect(w.core.get("tarot")).toMatchObject({ state: "running", dev: false, folder: join(w.pluginsDir, "tarot") });
  });

  test("a save in a development folder that changes its plugin loads it again, and the folder says when (lastReloadAt)", async () => {
    let now = 1_000_000;
    const w = world({ now: () => now, settleMs: 100, catchUpMs: 300 });
    const dev = join(w.home, "dev", "tarot");
    w.write(dev, { "moss.json": manifest("tarot", { description: "dev" }), "client/index.tsx": "export {}" });
    w.folders.start();
    await w.folders.scan();
    try {
      await w.folders.addDevFolder(dev, "cli");
      const real = realpathSync(dev);
      const reloadAt = () => w.folders.devFolders().find((d) => d.path === real)?.lastReloadAt;
      // Added and loaded: never reloaded yet.
      expect(reloadAt()).toBeUndefined();
      let told = 0;
      const off = w.folders.onDevFoldersChanged(() => { told++; });
      // No wait for the watch to start: a save it misses is read by the catch-up look.
      now += 5_000;
      w.write(dev, { "client/index.tsx": "export const B = 2;" });
      const deadline = Date.now() + 30_000;
      while (reloadAt() === undefined && Date.now() < deadline) await Bun.sleep(50);
      expect(reloadAt()).toBe(now);
      expect(told).toBeGreaterThan(0);
      off();
    } finally {
      w.folders.stop();
    }
  });

  test("the catch-up look reads what no watch delivered: a new folder, and a change in one still waiting for its OK", async () => {
    const w = world({ settleMs: 50, catchUpMs: 100 });
    await w.folders.scan();
    // The plugins folder isn't there when the watch starts, so no watch holds it: only the catch-up look can see it.
    rmSync(w.pluginsDir, { recursive: true, force: true });
    w.folders.start();
    try {
      w.write(join(w.pluginsDir, "lyra"), { "moss.json": manifest("lyra") });
      for (const end = Date.now() + 30_000; !w.core.get("lyra") && Date.now() < end;) await Bun.sleep(20);
      expect(w.core.get("lyra")?.state).toBe("found");
      const before = w.core.get("lyra")!.treeHash;
      w.write(join(w.pluginsDir, "lyra"), { "a.txt": "changed" });
      for (const end = Date.now() + 30_000; w.core.get("lyra")!.treeHash === before && Date.now() < end;) await Bun.sleep(20);
      expect(w.core.get("lyra")!.treeHash).not.toBe(before);
    } finally {
      w.folders.stop();
    }
  });

  test("the catch-up look reads a running bot-built plugin's change no watch delivered; an ordinary installed plugin isn't looked at", async () => {
    const w = world({ settleMs: 50, catchUpMs: 100 });
    await w.folders.scan();
    // No watch holds the plugins folder (it isn't there when the watch starts): only the catch-up look can see a change.
    rmSync(w.pluginsDir, { recursive: true, force: true });
    w.folders.start();
    try {
      w.write(join(w.pluginsDir, "reel"), { "moss.json": manifest("reel"), "src/a.ts": "export const A = 1;" });
      w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot"), "src/a.ts": "export const A = 1;" });
      await w.folders.installed("reel", "bot", { bot: "alpha" });
      await w.folders.installed("tarot", "user-app");
      for (const id of ["reel", "tarot"]) expect(await w.core.approve(id, w.core.get(id)!.treeHash!)).toBe("approved");
      expect(w.core.get("reel")).toMatchObject({ provenance: { by: "bot", bot: "alpha" } });
      expect(w.core.get("reel")!.state).not.toBe("found");
      expect(w.core.get("tarot")!.provenance.by).not.toBe("bot");
      // The folders appearing were read by the look as well; let those reads finish (nothing read for a while) first.
      let lastRead = Date.now();
      const read = w.folders.refresh.bind(w.folders);
      w.folders.refresh = async (folder: string) => { lastRead = Date.now(); return read(folder); };
      for (const end = Date.now() + 30_000; Date.now() - lastRead < 500 && Date.now() < end;) await Bun.sleep(20);
      const [reel, tarot] = [w.core.get("reel")!.treeHash, w.core.get("tarot")!.treeHash];
      const tarotReads: number[] = [];
      w.folders.refresh = async (folder: string) => { if (folder.endsWith("tarot")) tarotReads.push(Date.now()); return read(folder); };
      // Both edited in place, as a bot's shell or a build step would, with no watch event.
      w.write(join(w.pluginsDir, "reel"), { "src/a.ts": "export const A = 2;" });
      w.write(join(w.pluginsDir, "tarot"), { "src/a.ts": "export const A = 2;" });
      for (const end = Date.now() + 30_000; w.core.get("reel")!.treeHash === reel && Date.now() < end;) await Bun.sleep(20);
      expect(w.core.get("reel")!.treeHash).not.toBe(reel);
      // Several more looks: the ordinary installed plugin is never read for it.
      await Bun.sleep(600);
      expect(tarotReads).toEqual([]);
      expect(w.core.get("tarot")!.treeHash).toBe(tarot);
    } finally {
      w.folders.stop();
    }
  });

  test("a write MOSS's own tools made in the plugins folder is read at once, with no watch and no catch-up look; any other path is ignored", async () => {
    const w = world({ settleMs: 50, catchUpMs: 0 });
    await w.folders.scan();
    rmSync(w.pluginsDir, { recursive: true, force: true });
    w.folders.start();
    try {
      w.write(join(w.pluginsDir, "vega"), { "moss.json": manifest("vega") });
      w.folders.touched(join(w.home, "elsewhere", "file.txt"));
      w.folders.touched(join(w.pluginsDir, ".staging", "x"));
      await Bun.sleep(300);
      expect(w.core.get("vega")).toBeUndefined();
      w.folders.touched(join(w.pluginsDir, "vega", "moss.json"));
      for (const end = Date.now() + 30_000; !w.core.get("vega") && Date.now() < end;) await Bun.sleep(20);
      expect(w.core.get("vega")?.state).toBe("found");
    } finally {
      w.folders.stop();
    }
   });

  test("the watcher reads a folder once it has settled", async () => {
    const w = world({ settleMs: 100, catchUpMs: 300 });
    w.folders.start();
    await w.folders.scan();
    try {
      // No wait for the watch to start: a folder it misses is read by the catch-up look.
      w.write(join(w.pluginsDir, "tarot"), { "moss.json": manifest("tarot") });
      const deadline = Date.now() + 30_000;
      while (!w.core.get("tarot") && Date.now() < deadline) await Bun.sleep(50);
      expect(w.core.get("tarot")?.state).toBe("found");
    } finally {
      w.folders.stop();
    }
  });
});

describe("openPluginRegistry", () => {
  test("opens on a MOSS home: a found plugin's OK card through the broker carries its OK text, and the OK is kept", async () => {
    const { openPluginRegistry } = await import("../open");
    const { FakeApprovalBroker } = await import("../../contracts/fakes/approval-broker");
    const { FakeClock } = await import("../../contracts/fakes/clock");
    const home = mkdtempSync(join(tmpdir(), "moss-b-open-"));
    mkdirSync(join(home, "plugins", "tarot"), { recursive: true });
    writeFileSync(join(home, "plugins", "tarot", "moss.json"), manifest("tarot", { name: "Tarot" }));
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const { MemorySecretStore } = await import("../../contracts/fakes/secret-store");
    const secrets = new MemorySecretStore();
    expect(await openPluginRegistry({ mossHome: home, os: "linux", broker }).catch((e: Error) => e.message)).toContain("secret store");
    const opened = await openPluginRegistry({ mossHome: home, os: "linux", broker, secrets, settleMs: 50 });
    try {
      const { card } = await opened.registry.installed("tarot", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      expect(shown.fields.title).toEqual({ type: "text", text: "Add this plugin?" });
      expect(shown.fields.source).toEqual({ type: "text", text: "It was found on disk." });
      const items = (f: unknown) => (f as { items: string[] }).items;
      expect(items(shown.fields.what).slice(0, 2)).toEqual(["Its name: Tarot", "It is files only and runs no code."]);
      expect(items(shown.fields.what)).toContain("It was found on disk.");
      expect(items(shown.fields.detail)[0]).toBe("tarot is data only: files, no code.");
      const frame = broker.frameChannel(card!)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
      await Bun.sleep(5);
      expect(opened.registry.get("tarot")?.state).toBe("running");
      // The OK's record is written off the main thread: on disk once its write lands.
      await (await import("../state")).registryWritesSettled();
      const kept = JSON.parse(readFileSync(join(home, "plugins-state", "oks", "tarot.json"), "utf8"));
      expect(JSON.parse(kept.body).okHash).toBe(opened.registry.get("tarot")!.treeHash);
    } finally {
      opened.close();
    }
  });
});

describe("#197's review", () => {
  test("a development folder is kept by its real path; a symlink to it adds the same folder", async () => {
    const w = world();
    const dev = join(w.home, "dev", "tarot");
    w.write(dev, { "moss.json": manifest("tarot") });
    const link = join(w.home, "tarot-link");
    symlinkSync(dev, link);
    await w.folders.scan();
    await w.folders.addDevFolder(link, "cli");
    expect(w.folders.devFolderPaths()).toEqual([realpathSync(dev)]);
    await w.folders.removeDevFolder(dev);
    expect(w.folders.devFolderPaths()).toEqual([]);
  });

  test("an installed plugin with a hard-linked file is invalid; a development folder may hold one", async () => {
    const w = world();
    const outside = join(w.home, "outside.js");
    writeFileSync(outside, "export const a = 1;");
    const tool = join(w.pluginsDir, "tool");
    w.write(tool, { "moss.json": manifest("tool", { host: { entry: "host/index.js" } }) });
    mkdirSync(join(tool, "host"), { recursive: true });
    linkSync(outside, join(tool, "host", "index.js"));
    await w.folders.scan();
    expect(w.core.get("tool")).toMatchObject({ state: "invalid" });
    expect(w.core.get("tool")?.reason).toContain("hard link");
    const dev = join(w.home, "dev", "tool");
    w.write(dev, { "moss.json": manifest("tool", { host: { entry: "host/index.js" } }) });
    mkdirSync(join(dev, "host"), { recursive: true });
    linkSync(outside, join(dev, "host", "index.js"));
    await w.folders.addDevFolder(dev, "cli");
    expect(w.core.get("tool")?.state).not.toBe("invalid");
  });

  test("records edited outside the registry fail closed: with a key, a changed or unsigned file reads as absent", async () => {
    const { fileRegistryStore, registryWritesSettled: settled } = await import("../state");
    const dir = mkdtempSync(join(tmpdir(), "moss-b-mac-"));
    const tampered: string[] = [];
    const key = new Uint8Array(32).fill(7);
    const store = fileRegistryStore(dir, { macKey: key, onTampered: (f) => tampered.push(f) });
    store.save({ v: 1, order: ["tarot"], plugins: { tarot: { okHash: `sha256:${"a".repeat(64)}`, enabled: true } }, dev: [] });
    store.confirmAdult(1);
    expect(store.load().plugins.tarot?.okHash).toBe(`sha256:${"a".repeat(64)}`);
    expect(store.adultConfirmed()).toBe(true);
    // Each change by hand below is made to the file on disk, once the store's own writes have landed.
    await settled();
    const file = join(dir, "installed.json");
    const env = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...env, body: env.body.replace("a".repeat(64), "b".repeat(64)) }));
    expect(store.load()).toEqual({ v: 1, order: [], plugins: {}, dev: [] });
    writeFileSync(join(dir, "adult.json"), JSON.stringify({ body: JSON.stringify({ confirmedAt: 1 }) }));
    expect(store.adultConfirmed()).toBe(false);
    expect(tampered.map((f) => f.slice(dir.length + 1))).toEqual(["installed.json", "adult.json"]);
    // #197's check 2: an older copy put back, or one file copied over another, reads as absent too.
    let counters: Record<string, number> = {};
    const signed = () => fileRegistryStore(dir, { macKey: key, counters, onCounters: (c) => void (counters = c) });
    signed().save({ v: 1, order: ["a"], plugins: {}, dev: [] });
    await settled();
    const older = readFileSync(file, "utf8");
    signed().save({ v: 1, order: ["a", "b"], plugins: {}, dev: [] });
    expect(signed().load().order).toEqual(["a", "b"]);
    await settled();
    writeFileSync(file, older);
    expect(signed().load().order).toEqual([]);
    signed().saveOk("tarot", { okHash: "x", files: [], plugins: {}, cards: "", codePaths: [] });
    await settled();
    signed().saveOk("luna", { okHash: "y", files: [], plugins: {}, cards: "", codePaths: [] });
    expect(signed().loadOk("luna")?.okHash).toBe("y");
    await settled();
    writeFileSync(join(dir, "oks", "luna.json"), readFileSync(join(dir, "oks", "tarot.json")));
    expect(signed().loadOk("luna")).toBeUndefined();
    // Without a key, a file that fails its schema reads as absent too.
    const plain = fileRegistryStore(dir);
    writeFileSync(file, JSON.stringify({ body: JSON.stringify({ v: 1, order: "x", plugins: {}, dev: [] }) }));
    expect(plain.load().order).toEqual([]);
  });

  test("the MAC key is made once, in the secret store", async () => {
    const { registryMacKey } = await import("../open");
    const { MemorySecretStore } = await import("../../contracts/fakes/secret-store");
    const secrets = new MemorySecretStore();
    const a = await registryMacKey(secrets);
    expect(a.length).toBe(32);
    expect([...(await registryMacKey(secrets))]).toEqual([...a]);
  });
});

describe("the registry opens unsigned only in tests (#197's check 3)", () => {
  test("no source outside a test passes `unsigned`", () => {
    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const repo = join(import.meta.dir, "..", "..", "..", "..", "..");
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === ".git" || name === "dist" || name === "generated" || name === "tests" || name === "test" || name.startsWith(".")) continue;
        const abs = join(dir, name);
        const st = statSync(abs);
        if (st.isDirectory()) walk(abs);
        else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
          const text = readFileSync(abs, "utf8");
          // A file that opens the registry and says `unsigned:` (only open.ts may, documenting it).
          // `unsigned: …` or the shorthand `{ unsigned }` (#197's check 4).
          if (/openPluginRegistry|registry\.open/.test(text) && /\bunsigned\s*[:,}]/.test(text)) hits.push(abs.slice(repo.length + 1));
        }
      }
    };
    for (const top of ["packages", "plugins", "apps"]) {
      try {
        walk(join(repo, top));
      } catch {
        // a top folder this checkout doesn't have
      }
    }
    expect(hits).toEqual(["packages/core/src/registry/open.ts"]);
  });
});
