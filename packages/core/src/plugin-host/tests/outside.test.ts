// P5 (the owner, 2026-11-15: "Yes, named on the card"): a plugin's manifest names programs of the user's that its host
// half runs outside the plugin sandbox, and folders of the user's that it reads. On real plugin-host processes under the
// fence: the plugin that names them reads its named folder and nothing else of the user's, and its named program runs
// outside the fence (it reads a file the fence refuses the plugin); a program it doesn't name is refused. A plugin that
// names neither is refused both. A change to the list is a change card; OK'd, a new process has the new fence. Temp homes; nothing opens a window.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION } from "@waifucave/moss-plugin-sdk";
import type { Caller } from "@waifucave/moss-protocol";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { openPluginRegistry } from "../../registry/open";
import { foldersHere } from "../../registry/outside-homes";
import { ensurePluginRunFiles, guardedMcpServer } from "../../registry/plugin-run";
import { startPluginHost } from "../daemon-host";
import { expandUserPath, findProgram, outsideApi, outsideReadFolders } from "../api/outside";
import { pluginToolContained, pluginToolReadOnly, pluginWebTool, treeRunsOutside } from "../../registry/read-only-tools";
import { darwinDescribe } from "../../../test/helpers/darwin-only";

const USER: Caller = { kind: "user", client: "app" };
const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (cond()) return; await Bun.sleep(20); }
  throw new Error(`never: ${what}`);
}

const HOST = `
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
let api;
export async function start(a) { api = a; }
export async function stop() {}
export const read = async (args) => {
  try { return { ok: true, text: readFileSync(args.path, "utf8") }; } catch (e) { return { ok: false, err: String((e && e.code) || (e && e.message) || e) }; }
};
export const run = async (args) => {
  try { const r = await api.outside.run(args.program, args.args || []); return { ok: true, code: r.code, out: r.stdout }; } catch (e) { return { ok: false, err: String((e && e.message) || e).slice(0, 300) }; }
};
export const keep = async (args) => {
  try { mkdirSync(dirname(args.path), { recursive: true }); writeFileSync(args.path, args.text); return { ok: true, text: readFileSync(args.path, "utf8") }; } catch (e) { return { ok: false, err: String((e && e.code) || e) }; }
};
export const pid = async () => process.pid;
`;

function plugin(home: string, id: string, host: Record<string, unknown>, version = "1.0.0"): void {
  const root = join(home, "plugins", id);
  mkdirSync(join(root, "host"), { recursive: true });
  writeFileSync(join(root, "moss.json"), JSON.stringify({ manifest: 1, id, name: id, version, engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js", process: "own", ...host } }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(join(root, "host", "index.js"), HOST);
}

test("the folders it names: in the user's home, never the whole home or the MOSS home; a program by name on the PATH", async () => {
  const userHome = temp("cf-out-user-");
  const mossHome = join(userHome, ".moss");
  mkdirSync(join(userHome, "Notes"), { recursive: true });
  mkdirSync(mossHome, { recursive: true });
  const rec = (read: string[]) => ({ manifest: { host: { outside: { read } } } }) as never;
  expect(outsideReadFolders(rec(["~/Notes"]), { userHome, mossHome })).toEqual([join(userHome, "Notes")]);
  expect(outsideReadFolders(rec(["~/.moss", "~/.moss/secrets", "~"]), { userHome, mossHome })).toEqual([]);
  expect(outsideReadFolders(rec([userHome]), { userHome, mossHome })).toEqual([]);
  // A folder that holds the home (the reviewer's read 44: `/Users` opened the whole home) is never opened.
  expect(outsideReadFolders(rec([join(userHome, ".."), "/"]), { userHome, mossHome })).toEqual([]);
  expect(expandUserPath("~/a/b", "/Users/x")).toBe("/Users/x/a/b");
  const bin = temp("cf-out-bin-");
  writeFileSync(join(bin, "probe"), "#!/bin/sh\necho hi\n");
  chmodSync(join(bin, "probe"), 0o755);
  writeFileSync(join(bin, "plain"), "not a program");
  expect(await findProgram("probe", `/nonexistent:${bin}`)).toBe(join(bin, "probe"));
  expect(await findProgram("plain", bin)).toBeUndefined();
  // Named as the PATH names its folder, also through a link.
  const linked = join(temp("cf-out-link-"), "bin");
  symlinkSync(bin, linked);
  expect(await findProgram("probe", linked)).toBe(join(linked, "probe"));
  expect(await findProgram("/bin/cat", undefined)).toBe("/bin/cat");
});

test("\"of yours\": a program in MOSS's folder, the plugin's own or one it can write is refused, by its path or on the PATH; never run in MOSS's folder", async () => {
  const userHome = temp("cf-out-user-");
  const mossHome = join(userHome, ".moss");
  const own = join(mossHome, "plugins", "gitter");
  const picked = temp("cf-out-picked-");
  const bin = temp("cf-out-bin-");
  const mossBin = join(mossHome, "bin");
  for (const d of [own, mossBin, picked, bin]) mkdirSync(d, { recursive: true });
  const exe = (dir: string, name: string) => {
    writeFileSync(join(dir, name), "#!/bin/sh\necho ran\n");
    chmodSync(join(dir, name), 0o755);
    return join(dir, name);
  };
  const inMoss = exe(mossBin, "tool");
  const inOwn = exe(own, "tool");
  const inPick = exe(picked, "tool");
  exe(bin, "tool");
  const programs = [inMoss, inOwn, inPick, "tool"];
  const api = outsideApi({ userHome, mossHome, path: () => `${mossBin}:${bin}`, writable: () => [picked] });
  const ctx = { pluginId: "gitter", record: { manifest: { host: { outside: { programs } } }, folder: own } } as never;
  const run = (args: unknown[]) => (api["outside.run"] as (c: unknown, a: unknown[]) => Promise<{ code: number; stdout: string }>)(ctx, args);
  const refused = async (args: unknown[]) => { try { await run(args); return "ran"; } catch (e) { return (e as Error).message; } };
  for (const p of [inMoss, inOwn, inPick]) expect(await refused([p])).toContain("isn't a program of yours");
  // A bare name skips the PATH folder inside MOSS's home and finds the user's own.
  expect(await findProgram("tool", `${mossBin}:${bin}`, [mossHome])).toBe(join(bin, "tool"));
  expect(await run(["tool"])).toMatchObject({ code: 0, stdout: "ran\n" });
  // Run in the user's home by default; never in MOSS's folder.
  expect(await refused(["tool", [], { cwd: mossBin }])).toContain("MOSS's own folder");
  expect(await run(["tool", [], { cwd: bin }])).toMatchObject({ code: 0 });
});

test("a file the build staged for a tree runs outside for a plugin of the build's copy, while every file of its folder has its digest", async () => {
  const { createHash } = await import("node:crypto");
  const userHome = temp("cf-out-user-");
  const mossHome = join(userHome, ".moss");
  const dir = join(mossHome, "run", "bundled-plugins");
  const tool = join(dir, "kit", "bin", "tool");
  mkdirSync(join(tool, "lib"), { recursive: true });
  writeFileSync(join(tool, "tool"), "#!/bin/sh\necho ran\n", { mode: 0o700 });
  writeFileSync(join(tool, "lib", "part.txt"), "part");
  writeFileSync(join(dir, "kit", "bin", "loose"), "#!/bin/sh\necho loose\n", { mode: 0o700 });
  writeFileSync(join(dir, "kit", "top"), "#!/bin/sh\necho top\n", { mode: 0o700 });
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const staged = [join(tool, "tool"), join(tool, "lib", "part.txt"), join(dir, "kit", "top")];
  const digests = new Map(staged.map((p) => [p, sha(p)]));
  const programs = ["staged:bin/tool/tool", "staged:bin/loose", "staged:top", "staged:bin/../top", "staged:BIN/Tool/tool"];
  const api = outsideApi({ userHome, mossHome, path: () => "", staged: { dir, digests, built: (id) => id === "kit/exporter" } });
  const run = (pluginId: string, program: string) => (api["outside.run"] as (c: unknown, a: unknown[]) => Promise<{ code: number; stdout: string }>)({ pluginId, record: { manifest: { host: { outside: { programs } } }, folder: join(dir, "kit", "plugins", "exporter") } }, [program]);
  const refused = async (pluginId: string, program: string) => { try { await run(pluginId, program); return "ran"; } catch (e) { return (e as Error).message; } };
  // A staged file runs outside, for a plugin of the build's copy.
  expect(await run("kit/exporter", "staged:bin/tool/tool")).toMatchObject({ code: 0, stdout: "ran\n" });
  // A plugin that isn't of the build's copy is refused, as is a path outside the digests, one with "..", one with no folder of its own.
  expect(await refused("kit/other", "staged:bin/tool/tool")).toContain("isn't of MOSS's verified build");
  expect(await refused("kit/exporter", "staged:bin/loose")).toContain("isn't a file MOSS's build staged");
  expect(await refused("kit/exporter", "staged:bin/../top")).toContain("isn't a file the build staged");
  expect(await refused("kit/exporter", "staged:top")).toContain("folder of its own");
  // One changed byte in any file of its folder is refused; so is a file planted beside it, or one gone.
  writeFileSync(join(tool, "lib", "part.txt"), "parT");
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/part.txt isn't what the build shipped");
  writeFileSync(join(tool, "lib", "part.txt"), "part");
  expect(await run("kit/exporter", "staged:bin/tool/tool")).toMatchObject({ code: 0 });
  writeFileSync(join(tool, "lib", "extra.so"), "x");
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/extra.so isn't what the build shipped");
  rmSync(join(tool, "lib"), { recursive: true });
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/part.txt isn't what the build shipped");
  mkdirSync(join(tool, "lib"));
  writeFileSync(join(tool, "lib", "part.txt"), "part");
  expect(await run("kit/exporter", "staged:bin/tool/tool")).toMatchObject({ code: 0 });
  // A link in its folder is refused: a symlink in a staged file's place (even to the same bytes), a symlink or a hard
  // link planted beside it.
  const same = join(userHome, "same.txt");
  writeFileSync(same, "part");
  rmSync(join(tool, "lib", "part.txt"));
  symlinkSync(same, join(tool, "lib", "part.txt"));
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/part.txt isn't what the build shipped");
  rmSync(join(tool, "lib", "part.txt"));
  writeFileSync(join(tool, "lib", "part.txt"), "part");
  symlinkSync(same, join(tool, "lib", "more.txt"));
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/more.txt isn't what the build shipped");
  rmSync(join(tool, "lib", "more.txt"));
  linkSync(same, join(tool, "lib", "hard.txt"));
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("lib/hard.txt isn't what the build shipped");
  rmSync(join(tool, "lib", "hard.txt"));
  // Another case of the same path is not the staged path (the folder may be case-insensitive): refused.
  expect(await refused("kit/exporter", "staged:BIN/Tool/tool")).toContain("isn't a file MOSS's build staged");
  // The program itself gone (to come back later): refused.
  rmSync(join(tool, "tool"));
  expect(await refused("kit/exporter", "staged:bin/tool/tool")).toContain("isn't what the build shipped");
  // No staged copy on this computer: refused.
  const none = outsideApi({ userHome, mossHome, path: () => "" });
  await expect((none["outside.run"] as (c: unknown, a: unknown[]) => Promise<unknown>)({ pluginId: "kit/exporter", record: { manifest: { host: { outside: { programs } } } } }, ["staged:bin/tool/tool"])).rejects.toThrow("isn't of MOSS's verified build");
});

test("a tree that names programs outside its sandbox has no card-free tool: read-only, display-only, web and Browser lists, the build's copy's too", () => {
  const server = { type: "host", tools: { status: "preload", show: "preload", find: "preload", page: "preload", surf: "preload" }, readOnly: ["status"], contained: ["show"], webSearch: ["find"], webFetch: ["page"], browserTools: ["surf"] };
  const record = (id: string, outside: boolean) => ({
    id, state: "running", enabled: true, dev: false, okHash: "sha256:a", treeHash: "sha256:a", capabilities: [], granted: ["browser"], provenance: {}, source: "bundled",
    manifest: { host: { entry: "host/index.js", process: "own", ...(outside ? { outside: { programs: ["git"] } } : {}) }, contributes: { mcpServers: { tools: server } } },
  });
  const records = [record("plain", false), record("gitter", true)];
  const reg = { get: (id: string) => records.find((r) => r.id === id), list: () => records } as never;
  expect([treeRunsOutside(reg, "plain"), treeRunsOutside(reg, "gitter")]).toEqual([false, true]);
  const lists = (id: string, built?: () => boolean) => [
    pluginToolReadOnly(reg, id, "tools", "status", { fenced: true, ...(built ? { built } : {}) }),
    pluginToolContained(reg, id, "tools", "show", { fenced: true }),
    pluginWebTool(reg, id, "tools", "find", built ? { built } : {}) ?? false,
    pluginWebTool(reg, id, "tools", "page", built ? { built } : {}) ?? false,
    pluginWebTool(reg, id, "tools", "surf", built ? { built } : {}) ?? false,
  ];
  expect(lists("plain")).toEqual([true, true, "web-search", "web-fetch", "browser"]);
  expect(lists("gitter")).toEqual([false, false, false, false, false]);
  expect(lists("gitter", () => true)).toEqual([false, false, false, false, false]);
});

test("the build's copy is judged by the declaring plugin alone: a child that names a program asks for its own tools, its siblings' tools hold as before", () => {
  const server = { type: "host", tools: { find: "preload", page: "preload" }, webSearch: ["find"], webFetch: ["page"] };
  const record = (id: string, o: { outside?: boolean; tools?: boolean }) => ({
    id, state: "running", enabled: true, dev: false, okHash: "sha256:a", treeHash: "sha256:a", capabilities: [], granted: [], provenance: {}, source: "bundled",
    manifest: { host: { entry: "host/index.js", process: "own", ...(o.outside === true ? { outside: { programs: ["tool"] } } : {}) }, ...(o.tools === true ? { contributes: { mcpServers: { web: server } } } : {}) },
  });
  const tree = (withChild: boolean) => [record("kit", {}), record("kit/fetcher", { tools: true }), ...(withChild ? [record("kit/exporter", { outside: true, tools: true })] : [])];
  const regOf = (records: ReturnType<typeof tree>) => ({ get: (id: string) => records.find((r) => r.id === id), list: () => records }) as never;
  const built = () => true;
  const withChild = regOf(tree(true));
  const without = regOf(tree(false));
  // The child that names a program is judged outside; its sibling and the top are not.
  expect([treeRunsOutside(withChild, "kit/exporter", built), treeRunsOutside(withChild, "kit/fetcher", built), treeRunsOutside(withChild, "kit", built)]).toEqual([true, false, false]);
  // The sibling's web tools are judged exactly as without the child: nothing new asks.
  const web = (reg: never, id: string) => [pluginWebTool(reg, id, "web", "find", { built }) ?? false, pluginWebTool(reg, id, "web", "page", { built }) ?? false];
  expect(web(withChild, "kit/fetcher")).toEqual(web(without, "kit/fetcher"));
  expect(web(withChild, "kit/fetcher")).toEqual(["web-search", "web-fetch"]);
  // The declaring child's own tools ask.
  expect(web(withChild, "kit/exporter")).toEqual([false, false]);
  // Outside the build's copy the whole tree is judged, as before.
  expect([treeRunsOutside(withChild, "kit/fetcher"), treeRunsOutside(withChild, "kit/fetcher", () => false)]).toEqual([true, true]);
});

test("a named folder that holds the user's home or MOSS's, or lies in MOSS's, is refused with why: at install and when its folder is read", async () => {
  const { validatePluginFolder } = await import("../../registry/validate");
  const { readPluginFolder } = await import("../../registry/folders");
  const { installStaged } = await import("../../registry/install-folder");
  const top = temp("cf-out-homes-");
  const userHome = join(top, "user");
  const mossHome = join(userHome, ".moss");
  mkdirSync(join(mossHome, "plugins"), { recursive: true });
  mkdirSync(join(userHome, "Notes"), { recursive: true });
  const homes = { userHome, mossHome };
  const write = (name: string, read: string[]) => {
    const dir = join(top, "src", name);
    mkdirSync(join(dir, "host"), { recursive: true });
    writeFileSync(join(dir, "moss.json"), JSON.stringify({ manifest: 1, id: name, name, version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, host: { entry: "host/index.js", process: "own", outside: { read } } }));
    writeFileSync(join(dir, "package.json"), "{\"type\":\"module\"}");
    writeFileSync(join(dir, "host", "index.js"), "export async function start() {}\n");
    return dir;
  };
  const codes = async (dir: string) => (await validatePluginFolder(dir, { os: "macos", homes })).issues.filter((i) => i.severity === "error").map((i) => `${i.code}: ${i.message}`);
  expect(await codes(write("fine", ["~/Notes"]))).toEqual([]);
  expect(await codes(write("holder", [top]))).toEqual([`outside_folder_home: "${top}" holds your whole home folder, so it isn't a folder it may read outside its sandbox: name the folder inside your home that it needs`]);
  expect((await codes(write("mossish", ["~/.moss/plugins"])))[0]).toContain("is inside MOSS's own folder");
  // The registry reads it as invalid, with why.
  const read = await readPluginFolder(write("holder2", [userHome]), { source: "local", homes });
  expect(read.inputs[0]!.invalid).toContain("holds your whole home folder");
  // And an install is refused with the words.
  const refused = await installStaged(write("holder3", [top]), { pluginsDir: join(mossHome, "plugins"), stagingDir: join(top, "staging"), os: "macos", taken: () => false }).then(() => "installed", (e: Error) => e.message);
  expect(refused).toContain("isn't valid");
  expect(refused).toMatch(/holds (your whole home folder|MOSS's own folder)/);
});

darwinDescribe("programs and folders outside the sandbox (P5)", () => {
  test("a named folder: its other files read, never what a bot may not read (the coding agents' sign-ins, a password manager's, the browsers' stores: the plugin fence's last deny)", async () => {
    const home = temp("cf-out-");
    const userHome = temp("cf-out-user-");
    const files = {
      usage: join(userHome, ".codex", "sessions", "usage.jsonl"), auth: join(userHome, ".codex", "auth.json"), claudeUsage: join(userHome, ".claude", "stats.json"), claudeAuth: join(userHome, ".claude", ".credentials.json"),
      // A parent folder named: what a bot may never read stays out (a password manager's, a developer tool's sign-in, the
      // browsers' cookies), what's beside it reads.
      configApp: join(userHome, ".config", "app", "settings.json"), op: join(userHome, ".config", "op", "config"), gh: join(userHome, ".config", "gh", "hosts.yml"),
      notes: join(userHome, "Library", "Notes", "n.txt"), cookies: join(userHome, "Library", "Cookies", "Cookies.binarycookies"), onePassword: join(userHome, "Library", "Application Support", "1Password", "data.sqlite"),
    };
    for (const f of Object.values(files)) {
      mkdirSync(join(f, ".."), { recursive: true });
      writeFileSync(f, `contents of ${f.slice(userHome.length)}`);
    }
    plugin(home, "usage", { outside: { read: ["~/.codex", "~/.claude", "~/.config", "~/Library"] } });
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome, log: () => undefined });
    try {
      const { card } = await opened.registry.installed("usage", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
      await until(() => opened.registry.get("usage")?.state !== "found", "usage OK'd");
      type Read = { ok: boolean; text?: string; err?: string };
      const read = (path: string) => ph.host.invoke<Read>({ pluginId: "usage", handler: "read", args: { path }, caller: USER });
      expect(await read(files.usage)).toEqual({ ok: true, text: "contents of /.codex/sessions/usage.jsonl" });
      expect(await read(files.claudeUsage)).toEqual({ ok: true, text: "contents of /.claude/stats.json" });
      expect(await read(files.auth)).toEqual({ ok: false, err: "EPERM" });
      expect(await read(files.claudeAuth)).toEqual({ ok: false, err: "EPERM" });
      expect(await read(files.configApp)).toEqual({ ok: true, text: "contents of /.config/app/settings.json" });
      expect(await read(files.notes)).toEqual({ ok: true, text: "contents of /Library/Notes/n.txt" });
      for (const f of [files.op, files.gh, files.cookies, files.onePassword]) expect([f, await read(f)]).toEqual([f, { ok: false, err: "EPERM" }]);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 120_000);

  test("a folder it names to write: made, written and read there, by its host half and by its stdio server; the folder beside it isn't its own", async () => {
    const home = temp("cf-out-"), userHome = temp("cf-out-user-");
    plugin(home, "letters", { outside: { write: ["~/.letters"] } });
    const named = join(userHome, ".letters"), beside = join(userHome, ".mail", "a.txt");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() }), secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome, log: () => undefined });
    try {
      const { card } = await opened.registry.installed("letters", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      expect(JSON.stringify(shown)).toContain("~/.letters");
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() } }, { role: "app" });
      await until(() => opened.registry.get("letters")?.state !== "found", "letters OK'd");
      const keep = (path: string) => ph.host.invoke<{ ok: boolean; text?: string }>({ pluginId: "letters", handler: "keep", args: { path, text: "a letter" }, caller: USER });
      expect(await keep(join(named, "in", "1.txt"))).toEqual({ ok: true, text: "a letter" });
      expect((await keep(beside)).ok).toBe(false);

      // Its stdio server, started as the engine starts one (`pluginStdioPrepare`): the folders of its own entry.
      const root = join(home, "plugins", "letters");
      writeFileSync(join(root, "probe.mjs"), `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const keep = (dir) => { try { mkdirSync(dir, { recursive: true }); writeFileSync(dir + "/2.txt", "from " + process.env.MOSS_SESSION); return readFileSync(dir + "/2.txt", "utf8"); } catch (e) { return "refused"; } };
console.log(JSON.stringify([keep(${JSON.stringify(join(named, "out"))}), keep(${JSON.stringify(join(userHome, ".mail"))})]));
`);
      const guard = { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome } };
      const server = guardedMcpServer<{ command: string; args?: string[]; env?: Record<string, string> }>({ command: "bun", args: ["probe.mjs"] }, root, guard, "letters", undefined, { session: "s_1", writes: foldersHere(["~/.letters"], { userHome, mossHome: home }) });
      const r = Bun.spawnSync([server.command, ...(server.args ?? [])], { cwd: root, env: server.env, stdout: "pipe", stderr: "pipe" });
      expect([r.stdout.toString().trim(), r.stderr.toString()]).toEqual([JSON.stringify(["from s_1", "refused"]), ""]);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 120_000);

  test("a server of any usual shape starts with nothing but its own words in its log: with a package of its own, one it can do without, in TypeScript, or one that starts a program", () => {
    const home = temp("cf-out-"), userHome = temp("cf-out-user-"), root = join(home, "plugins", "shapes");
    const write = (file: string, text: string) => { mkdirSync(join(root, file, ".."), { recursive: true }); writeFileSync(join(root, file), text); };
    write("package.json", JSON.stringify({ name: "shapes", type: "module" }));
    write("node_modules/dep/package.json", JSON.stringify({ name: "dep", type: "module", main: "index.js" }));
    write("node_modules/dep/index.js", "export const dep = \"dep\";");
    write("server/package.js", "import { dep } from \"dep\"; console.log(dep);");
    write("server/optional.js", "try { await import(\"not-there\"); } catch { console.log(\"without\"); }");
    write("server/typed.ts", "const word: string = \"typed\"; console.log(word);");
    write("server/starts.js", "import { spawnSync } from \"node:child_process\"; const r = spawnSync(\"bun\", [import.meta.dir + \"/package.js\"], { encoding: \"utf8\" }); console.log(\"started \" + r.stdout.trim() + r.stderr);");
    const guard = { files: ensurePluginRunFiles(join(home, "run", "plugin-host"), { mossHome: home }), shared: [], fence: { userHome } };
    const ran = (file: string) => {
      const server = guardedMcpServer<{ command: string; args?: string[]; env?: Record<string, string> }>({ command: "bun", args: [join(root, "server", file)] }, root, guard, "shapes");
      const r = Bun.spawnSync([server.command, ...(server.args ?? [])], { cwd: root, env: server.env, stdout: "pipe", stderr: "pipe" });
      return [file, r.stdout.toString().trim(), r.stderr.toString()];
    };
    expect(["package.js", "optional.js", "typed.ts", "starts.js"].map(ran)).toEqual([["package.js", "dep", ""], ["optional.js", "without", ""], ["typed.ts", "typed", ""], ["starts.js", "started dep", ""]]);
  }, 60_000);

  test("a host half with one line of code starts with nothing in the log but the engine's own line of its start", async () => {
    const home = temp("cf-out-"), userHome = temp("cf-out-user-"), root = join(home, "plugins", "empty"), lines: string[] = [];
    plugin(home, "empty", {});
    writeFileSync(join(root, "host", "index.js"), "export const ping = async () => \"pong\";\n");
    const broker = new FakeApprovalBroker({ clock: new FakeClock() }), secrets = new MemorySecretStore();
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome, log: (l) => lines.push(l) });
    try {
      const { card } = await opened.registry.installed("empty", "app");
      const shown = broker.cards().find((c) => c.id === card)!;
      await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() } }, { role: "app" });
      await until(() => opened.registry.get("empty")?.state !== "found", "empty OK'd");
      expect(await ph.host.invoke<string>({ pluginId: "empty", handler: "ping", args: null, caller: USER })).toBe("pong");
      expect(lines.filter((l) => l.startsWith("[plugin-host own:empty]"))).toEqual([]);
      expect(lines.some((l) => l.startsWith("[plugin-host] own:empty runs in process "))).toBe(true);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 60_000);

  test("named: its folder read and its program run outside the fence; not named: refused; the folder dropped, out of its fence", async () => {
    const home = temp("cf-out-");
    const userHome = temp("cf-out-user-");
    mkdirSync(join(userHome, "Notes"), { recursive: true });
    mkdirSync(join(userHome, "Private"), { recursive: true });
    const note = join(userHome, "Notes", "note.txt");
    const secret = join(userHome, "Private", "secret.txt");
    writeFileSync(note, "the named folder's note");
    writeFileSync(secret, "a file the fence refuses");
    const bin = temp("cf-out-bin-");
    const probe = join(bin, "outside-cat");
    writeFileSync(probe, "#!/bin/sh\nexec /bin/cat \"$1\"\n");
    chmodSync(probe, 0o755);
    plugin(home, "reader", { outside: { programs: [probe], read: ["~/Notes"] } });
    plugin(home, "plain", {});
    const broker = new FakeApprovalBroker({ clock: new FakeClock() });
    const secrets = new MemorySecretStore();
    const lines: string[] = [];
    const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker, secrets, settleMs: 50 });
    const ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets, userHome, log: (l) => lines.push(l) });
    try {
      const cards: Record<string, string> = {};
      const approve = async (id: string) => {
        const { card } = await opened.registry.installed(id, "app");
        const shown = broker.cards().find((c) => c.id === card)!;
        cards[id] = JSON.stringify(shown);
        await broker.answer(card!, { optionId: "approve", hash: shown.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card!)!, input: "click", at: Date.now() }, ...((shown.children ?? []).some((c) => c.checked) ? { children: shown.children!.filter((c) => c.checked).map((c) => c.id) } : {}) }, { role: "app" });
        await until(() => opened.registry.get(id)?.state !== "found", `${id} OK'd`);
      };
      for (const id of ["reader", "plain"]) await approve(id);
      // Its OK card names each, with its warning; the plain one's names neither.
      expect(cards.reader).toContain(`It runs this program of yours outside MOSS's sandbox, with whatever arguments it chooses and your own access (your sign-ins, your Keychain, your files and your network): ${probe}.`);
      expect(cards.reader).toContain("It reads this folder of yours outside its sandbox: ~/Notes.");
      expect(cards.plain).not.toContain("outside");
      type Read = { ok: boolean; text?: string; err?: string };
      type Ran = { ok: boolean; code?: number; out?: string; err?: string };
      const read = (id: string, path: string) => ph.host.invoke<Read>({ pluginId: id, handler: "read", args: { path }, caller: USER });
      const run = (id: string, program: string, args: string[]) => ph.host.invoke<Ran>({ pluginId: id, handler: "run", args: { program, args }, caller: USER });

      // The plugin that names them: its folder read, nothing else of the user's; its program outside the fence.
      expect(await read("reader", note)).toEqual({ ok: true, text: "the named folder's note" });
      expect((await read("reader", secret)).ok).toBe(false);
      expect(await run("reader", probe, [secret])).toEqual({ ok: true, code: 0, out: "a file the fence refuses" });
      expect(lines.some((l) => l.includes(`reader ran ${probe} outside its sandbox: exit 0`))).toBe(true);
      expect(lines.join("\n")).not.toContain(secret);
      const other = await run("reader", "/bin/cat", [secret]);
      expect(other.ok).toBe(false);
      expect(other.err).toContain("isn't a program reader names outside its sandbox");

      // The plugin that names neither: both refused.
      expect((await read("plain", note)).ok).toBe(false);
      const plainRun = await run("plain", probe, [secret]);
      expect(plainRun.ok).toBe(false);
      expect(plainRun.err).toContain("isn't a program plain names outside its sandbox");

      // A folder added to its manifest asks again (a change card); OK'd, its new process reads it.
      const pid1 = await ph.host.invoke<number>({ pluginId: "reader", handler: "pid", args: null, caller: USER });
      mkdirSync(join(userHome, "More"), { recursive: true });
      writeFileSync(join(userHome, "More", "more.txt"), "another named folder's file");
      plugin(home, "reader", { outside: { programs: [probe], read: ["~/Notes", "~/More"] } }, "1.0.1");
      await opened.folders.scan();
      await until(() => opened.registry.get("reader")?.state === "found", "the folder added asks again");
      await approve("reader");
      expect(cards.reader).toContain("It reads these folders of yours outside its sandbox: ~/Notes, ~/More.");
      expect(await read("reader", join(userHome, "More", "more.txt"))).toEqual({ ok: true, text: "another named folder's file" });
      const pid2 = await ph.host.invoke<number>({ pluginId: "reader", handler: "pid", args: null, caller: USER });
      expect(pid2).not.toBe(pid1);
      // Both folders dropped: a change to the list is a change card too; OK'd, its next process reads neither.
      plugin(home, "reader", { outside: { programs: [probe] } }, "1.0.2");
      await opened.folders.scan();
      await until(() => opened.registry.get("reader")?.state === "found", "the folders dropped ask again");
      await approve("reader");
      expect(cards.reader).not.toContain("It reads");
      expect((await read("reader", note)).ok).toBe(false);
      expect(await ph.host.invoke<number>({ pluginId: "reader", handler: "pid", args: null, caller: USER })).not.toBe(pid2);
    } finally {
      await ph.close();
      opened.close();
    }
  }, 120_000);
});

test("an update or a bot's edit that changes what it names outside its sandbox waits for a new OK; the same lists don't", async () => {
  const { updateAddsTrigger, workshopAdds } = await import("../../registry/changes");
  const fp = (outside?: unknown) => ({
    class: "code" as const, capabilities: [], networkHosts: [], helperPermissions: [], hookEvents: [], fetchesCode: [], addons: false, adult: false,
    runs: JSON.stringify({ host: { entry: "host/index.js", process: "own", ...(outside === undefined ? {} : { outside }) } }), defaults: "{}", reaches: "{}", dynamicHosts: false, label: "{}", agentBackends: "[]",
  });
  const snap = (p: ReturnType<typeof fp>) => ({ okHash: "a", files: [], plugins: { "": p }, cards: "", codePaths: [] });
  expect(updateAddsTrigger(snap(fp()), snap(fp()))).toBeUndefined();
  expect(updateAddsTrigger(snap(fp({ programs: ["codex"] })), snap(fp({ programs: ["codex"] })))).toBeUndefined();
  for (const [before, after] of [[undefined, { programs: ["codex"] }], [{ programs: ["codex"] }, { programs: ["codex", "claude"] }], [{ read: ["~/.codex"] }, { read: ["~/.codex", "~/.ssh"] }], [{ read: ["~/.codex"] }, undefined], [{ write: ["~/.letters"] }, { write: ["~/.letters", "~/.codex"] }]] as const) {
    expect(updateAddsTrigger(snap(fp(before)), snap(fp(after)))).toContain("changes the programs it runs or the folders it reads or writes outside its sandbox");
    expect(workshopAdds(snap(fp(before)), snap(fp(after)))).toContain("outside its sandbox");
  }
});

test("a server's own folders of the person's count the same: a change to them waits for a new OK, a server that names none reads as before", async () => {
  const { updateAddsTrigger } = await import("../../registry/changes");
  const fp = (outside?: unknown) => ({
    class: "code" as const, capabilities: [], networkHosts: [], helperPermissions: [], hookEvents: [], fetchesCode: [], addons: false, adult: false,
    runs: JSON.stringify({ mcp: [{ name: "box", command: "bun", args: [], env: {}, ...(outside === undefined ? {} : { outside }) }] }), defaults: "{}", reaches: "{}", dynamicHosts: false, label: "{}", agentBackends: "[]",
  });
  const snap = (p: ReturnType<typeof fp>) => ({ okHash: "a", files: [], plugins: { "": p }, cards: "", codePaths: [] });
  expect(updateAddsTrigger(snap(fp({ write: ["~/.letters"] })), snap(fp({ write: ["~/.letters"] })))).toBeUndefined();
  for (const [before, after] of [[undefined, { write: ["~/.letters"] }], [{ write: ["~/.letters"] }, { write: ["~/.mail"] }]] as const) expect(updateAddsTrigger(snap(fp(before)), snap(fp(after)))).toContain("reads or writes outside its sandbox");
});

test("with no user home named, a program runs in an empty stand-in folder, never the real home", async () => {
  const mossHome = temp("cf-out-moss-");
  const bin = temp("cf-out-bin-");
  writeFileSync(join(bin, "where"), "#!/bin/sh\npwd -P\n");
  chmodSync(join(bin, "where"), 0o755);
  const api = outsideApi({ mossHome, path: () => bin });
  const ctx = { pluginId: "p", record: { manifest: { host: { outside: { programs: ["where"] } } } } } as never;
  const r = (await api["outside.run"]!(ctx, ["where"])) as { stdout: string };
  expect(r.stdout.trim()).toBe(realpathSync(join(tmpdir(), "moss-no-user-home")));
  expect(r.stdout.trim()).not.toBe(realpathSync(homedir()));
});

test("on Windows a staged program is named without its extension: `staged:server/node` is the node.exe the build staged; on any other system it is not", async () => {
  const { createHash } = await import("node:crypto");
  const { resolveStagedProgramAsync, resolveStagedProgram } = await import("../api/outside");
  const dir = join(temp("cf-out-win-"), "bundled-plugins");
  const folder = join(dir, "kit", "server");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "node.exe"), "exe");
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const staged = { dir, digests: new Map([[join(folder, "node.exe"), sha(join(folder, "node.exe"))]]), built: (id: string) => id === "kit" };
  const real = process.platform;
  const as = (p: string) => Object.defineProperty(process, "platform", { value: p, configurable: true });
  try {
    as("win32");
    expect(await resolveStagedProgramAsync("staged:server/node", "server/node", "kit", staged)).toBe(join(folder, "node.exe"));
    expect(resolveStagedProgram("staged:server/node", "server/node", "kit", staged)).toBe(join(folder, "node.exe"));
    as("linux");
    await expect(resolveStagedProgramAsync("staged:server/node", "server/node", "kit", staged)).rejects.toThrow("isn't a file MOSS's build staged");
  } finally {
    as(real);
  }
});

test("a staged program of a placed folder runs where the build's copy keeps it, checked on its first start against the digests staging took from the manifest", async () => {
  const { createHash } = await import("node:crypto");
  const { resolveOutsideProgramAsync } = await import("../api/outside");
  const home = temp("cf-out-placed-");
  const dir = join(home, "run", "bundled-plugins");
  mkdirSync(join(dir, "kit"), { recursive: true });
  const tree = join(home, "bin", "plugins", "kit");
  const folder = join(tree, "server");
  mkdirSync(join(folder, "out"), { recursive: true });
  const exe = process.platform === "win32" ? "node.exe" : "node";
  writeFileSync(join(folder, exe), "a program");
  writeFileSync(join(folder, "out", "main.js"), "its code");
  const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
  const digests = new Map([[join(folder, exe), sha(join(folder, exe))], [join(folder, "out", "main.js"), sha(join(folder, "out", "main.js"))]]);
  const staged = { dir, digests, built: (id: string) => id === "kit", inPlace: new Map([["kit", { tree, folders: ["server"] }]]) };
  const o = { mossHome: home, path: undefined, writable: [], staged };
  const ctx = { pluginId: "kit", record: undefined };
  expect(await resolveOutsideProgramAsync("staged:server/node", ctx, o)).toMatchObject({ at: join(folder, exe), cwd: folder, check: { files: 2, hashed: 2 } });
  // A file of its folder that the build didn't ship: it doesn't start, and says why in plain words.
  writeFileSync(join(folder, "out", "planted.js"), "x");
  await expect(resolveOutsideProgramAsync("staged:server/node", ctx, o)).rejects.toThrow("isn't what the build shipped");
  rmSync(join(folder, "out", "planted.js"));
  // A file changed after the build: the same.
  writeFileSync(join(folder, "out", "main.js"), "changed code");
  await expect(resolveOutsideProgramAsync("staged:server/node", ctx, o)).rejects.toThrow("was changed after MOSS staged it");
  // Not in the placed folder's list: it is looked for in the staged copy, where it isn't.
  const notPlaced = { ...staged, inPlace: new Map([["kit", { tree, folders: ["other"] }]]) };
  await expect(resolveOutsideProgramAsync("staged:server/node", ctx, { ...o, staged: notPlaced })).rejects.toThrow("isn't a file MOSS's build staged");
});
