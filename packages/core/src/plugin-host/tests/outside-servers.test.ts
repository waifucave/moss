// A plugin's own servers (`api.outside.serve`, `outside-servers.ts`): a tiny echo server on 127.0.0.1, started by the
// engine's supervisor from a temp MOSS home with a throwaway HOME in its env, and a fake registry. Only loopback is
// used: the check that a server answers on no other address of this computer is given a fake address list.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OUTSIDE_SERVER_RESTARTED_EVENT } from "@waifucave/moss-plugin-sdk/api-calls";
import type { PluginRecord, RegistryChange } from "../../contracts/plugin-registry";
import { DOWNLOAD_STAMP, downloadFolder, PluginDownloads } from "../../plugin-downloads";
import { outsideApi, outsideServersApi, type StagedPrograms } from "../api/outside";
import { uiPluginViews } from "../ui";
import { spawnPlan } from "../../agents/process/spawn-plan";
import { PluginServers, realServerWorld, type ServerChild, type ServerWorld } from "../api/outside-servers";

const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
const children: ServerChild[] = [];
afterAll(() => {
  for (const c of children) try { c.kill("SIGKILL"); } catch { /* ended */ }
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const until = async (cond: () => boolean, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await Bun.sleep(10);
  return cond();
};

/** The echo server: answers "hello" to a request that carries its token, 401 otherwise. `crash-once`: the first run
 *  (no marker file yet) exits soon after it is ready. */
const ECHO = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [port, tokenFile, mode, marker] = process.argv.slice(2);
const token = readFileSync(tokenFile, "utf8");
Bun.serve({ hostname: "127.0.0.1", port: Number(port), fetch(req) {
  return req.headers.get("x-token") === token ? new Response("hello " + (process.env.ECHO_NAME ?? "")) : new Response("no", { status: 401 });
} });
console.log("echo listening on " + port);
if (mode === "crash-once" && !existsSync(marker)) { writeFileSync(marker, "1"); setTimeout(() => process.exit(3), 200); }
`;
const bun = process.execPath;
const scripts = temp("moss-servers-scripts-");
const echo = join(scripts, "echo.js");
writeFileSync(echo, ECHO);

/** A registry of a few records that says when one changes. */
function registryOf(...records: PluginRecord[]) {
  const map = new Map(records.map((r) => [r.id, r]));
  const fns = new Set<(c: RegistryChange) => void>();
  return {
    get: (id: string) => map.get(id),
    watch: (fn: (c: RegistryChange) => void) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
    set(id: string, patch: Partial<PluginRecord>) {
      map.set(id, { ...map.get(id)!, ...patch } as PluginRecord);
      for (const fn of fns) fn({ type: "plugin", id, state: map.get(id)!.state });
    },
    remove(id: string) {
      map.delete(id);
      for (const fn of fns) fn({ type: "removed", id });
    },
  };
}

function record(id: string, outside: Record<string, unknown>, downloads?: Record<string, unknown>): PluginRecord {
  const folder = temp(`moss-servers-plugin-${id}-`);
  return { id, folder, enabled: true, state: "running", treeHash: "tree-1", granted: [], manifest: { manifest: 1, id, name: id, host: { entry: "host/index.js", process: "own", outside }, ...(downloads !== undefined ? { downloads } : {}) } } as unknown as PluginRecord;
}

/** The real world on loopback, every child recorded; no address of this computer but loopback is ever tried: the
 *  "other addresses" are the test's own (`others`), answered by `elsewhere`. */
function world(o: { others?: string[]; elsewhere?: (host: string) => boolean } = {}): ServerWorld & { started: ServerChild[] } {
  const started: ServerChild[] = [];
  return {
    started,
    spawn: (argv, opts) => {
      const c = realServerWorld.spawn(argv, opts);
      started.push(c);
      children.push(c);
      return c;
    },
    freePort: realServerWorld.freePort,
    portFree: realServerWorld.portFree,
    connects: (host, port, ms) => (host === "127.0.0.1" ? realServerWorld.connects(host, port, ms) : Promise.resolve(o.elsewhere?.(host) ?? false)),
    otherAddresses: () => o.others ?? [],
  };
}

function setup(records: PluginRecord[], o: { world?: ServerWorld & { started: ServerChild[] }; downloads?: PluginDownloads; home?: string; staged?: StagedPrograms } = {}) {
  const home = o.home ?? temp("moss-servers-home-");
  const userHome = temp("moss-servers-user-");
  const registry = registryOf(...records);
  const lines: string[] = [];
  const heard: { pluginId: string; event: string; value: unknown }[] = [];
  const w = o.world ?? world();
  const servers = new PluginServers({
    home, userHome, registry, log: (l) => lines.push(l), world: w, notify: (pluginId, event, value) => heard.push({ pluginId, event, value }),
    readyMs: 15_000, restart: { delaysMs: [50, 100], crashLimit: 3, crashWindowMs: 10_000 }, stopGraceMs: 200,
    ...(o.downloads !== undefined ? { downloads: o.downloads } : {}),
    ...(o.staged !== undefined ? { staged: o.staged } : {}),
  });
  return { home, userHome, registry, lines, heard, world: w, servers };
}

const ARGS = ["${port}", "${tokenFile}"];
const ctxOf = (r: PluginRecord) => ({ pluginId: r.id, record: r });
const ended = (c: ServerChild, ms = 5_000) => Promise.race([c.exited.then(() => true), Bun.sleep(ms).then(() => false)]);

describe("a plugin's own servers (outside.serve)", () => {
  test("a declared program starts as the person and its url answers, with the token from its token file", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w, userHome, home } = setup([r]);
    const env = { HOME: userHome, ECHO_NAME: "editor" };
    const answer = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { env, readyLine: "echo listening", name: "web" });
    expect(answer.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(answer.token).toMatch(/^[0-9a-f]{64}$/);
    const tokenFile = join(home, "plugin-data", "editor", ".moss-servers", "web.token");
    expect(readFileSync(tokenFile, "utf8")).toBe(answer.token);
    if (process.platform !== "win32") expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    const ok = await fetch(answer.url, { headers: { "x-token": answer.token } });
    expect([ok.status, await ok.text()]).toEqual([200, "hello editor"]);
    expect((await fetch(answer.url)).status).toBe(401);
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
  });

  test("a server whose program is not a .cmd starts exactly as before: its resolved program and arguments, no cmd.exe, no verbatim arguments", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const seen: string[][] = [];
    const base = world();
    const w = { ...base, spawn: (argv: readonly string[], opts: { cwd: string; env: Record<string, string> }) => { seen.push([...argv]); return base.spawn(argv, opts); } };
    const { servers, home } = setup([r], { world: w });
    const answer = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
    expect((await fetch(answer.url, { headers: { "x-token": answer.token } })).status).toBe(200);
    // What the world was asked to start: the program, then the arguments with `${port}` and `${tokenFile}` filled; nothing wrapped.
    expect(seen).toHaveLength(1);
    expect(seen[0]![0]).toBe(bun);
    expect(seen[0]!.slice(1, 2)).toEqual([echo]);
    expect(seen[0]!.slice(2)).toEqual([String(new URL(answer.url).port), join(home, "plugin-data", "editor", ".moss-servers", "web.token")]);
    // And the plan the real world makes of it keeps the file, the arguments, and no verbatim flag.
    expect(spawnPlan(seen[0]![0]!, seen[0]!.slice(1), "win32")).toEqual({ file: bun, args: seen[0]!.slice(1), verbatim: false });
    expect(spawnPlan(seen[0]![0]!, seen[0]!.slice(1))).toEqual({ file: bun, args: seen[0]!.slice(1), verbatim: false });
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
  });

  test("without a readyLine it is ready when its port takes a connection", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    const answer = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], {});
    expect((await fetch(answer.url, { headers: { "x-token": answer.token } })).status).toBe(200);
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
  });

  test("a second serve with the same name returns the running one", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    const a = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
    const b = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening", name: "web" });
    expect(b).toEqual(a);
    expect(w.started.length).toBe(1);
    servers.close();
  });

  test("two serves of one name at once start one process and get one answer", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    const [a, b] = await Promise.all([
      servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" }),
      servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening", name: "web" }),
    ]);
    expect(b).toEqual(a);
    expect(w.started.length).toBe(1);
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
  });

  test("an undeclared program is refused, and so is one under another server's name; nothing starts", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }], programs: ["/usr/bin/true"] });
    const { servers, world: w } = setup([r]);
    await expect(servers.serve(ctxOf(r), "/usr/bin/true", [...ARGS], {})).rejects.toThrow(/isn't a server editor's manifest lists/);
    await expect(servers.serve(ctxOf(r), "/usr/bin/true", [...ARGS], { name: "web" })).rejects.toThrow(/isn't a server editor's manifest lists/);
    const none = record("plain", {});
    const s2 = setup([none], { world: w });
    await expect(s2.servers.serve(ctxOf(none), bun, [echo, ...ARGS], {})).rejects.toThrow(/isn't a server plain's manifest lists/);
    expect(w.started.length).toBe(0);
  });

  test("args and env that don't name the token file are refused; nothing starts", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    await expect(servers.serve(ctxOf(r), bun, [echo, "${port}"], {})).rejects.toThrow(/don't name \$\{tokenFile\}/);
    expect(w.started.length).toBe(0);
  });

  test("the server is stopped when the plugin stops, is turned off, is removed, and when the engine stops", async () => {
    for (const how of ["stopped", "off", "removed", "engine"] as const) {
      const r = record("editor", { servers: [{ name: "web", program: bun }] });
      const { servers, world: w, registry, lines } = setup([r]);
      await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
      const c = w.started[0]!;
      if (how === "stopped") registry.set("editor", { state: "stopped" } as Partial<PluginRecord>);
      else if (how === "off") registry.set("editor", { enabled: false });
      else if (how === "removed") registry.remove("editor");
      else servers.close();
      expect([how, await ended(c)]).toEqual([how, true]);
      expect(servers.pidOf("editor", "web")).toBeUndefined();
      expect(lines.some((l) => l.includes(`server web stopped (pid ${c.pid})`))).toBe(true);
      servers.close();
    }
  });

  test("a server started again after a stop gets its last port when it's free, and a new one when it isn't", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    const a = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
    servers.stop("editor", "web", "the test stopped it");
    expect(await ended(w.started[0]!)).toBe(true);
    const b = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
    expect(b.url).toBe(a.url);
    expect(b.token).not.toBe(a.token);
    servers.stop("editor", "web", "the test stopped it");
    expect(await ended(w.started[1]!)).toBe(true);
    // Its last port taken by something else: a new one.
    const port = Number(new URL(a.url).port);
    const holder = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
    try {
      const c = await servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" });
      expect(c.url).not.toBe(a.url);
      expect((await fetch(c.url, { headers: { "x-token": c.token } })).status).toBe(200);
    } finally {
      holder.stop(true);
      servers.close();
    }
  });

  test("outside.stop stops it, and nothing restarts it", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w } = setup([r]);
    const api = outsideServersApi(servers);
    await api["outside.serve"]!({ pluginId: r.id, record: r } as never, [bun, [echo, ...ARGS], { readyLine: "echo listening" }]);
    await api["outside.stop"]!({ pluginId: r.id, record: r } as never, ["web"]);
    expect(await ended(w.started[0]!)).toBe(true);
    await Bun.sleep(300);
    expect(w.started.length).toBe(1);
    servers.close();
  });

  test("a crash restarts it with backoff on the same port and token, and the component hears it", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, world: w, heard, lines } = setup([r]);
    const marker = join(temp("moss-servers-marker-"), "ran");
    const a = await servers.serve(ctxOf(r), bun, [echo, ...ARGS, "crash-once", marker], { readyLine: "echo listening" });
    expect(await until(() => heard.length === 1, 8_000)).toBe(true);
    expect(heard[0]).toEqual({ pluginId: "editor", event: OUTSIDE_SERVER_RESTARTED_EVENT, value: { name: "web", url: a.url } });
    expect(lines.some((l) => /server web restarting in 50 ms: it exited \(pid \d+, code 3\)/.test(l))).toBe(true);
    expect(w.started.length).toBe(2);
    expect((await fetch(a.url, { headers: { "x-token": a.token } })).status).toBe(200);
    servers.close();
    expect(await ended(w.started[1]!)).toBe(true);
  });

  test("a server reachable on a non-loopback address is stopped and refused", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const w = world({ others: ["192.0.2.10"], elsewhere: (h) => h === "192.0.2.10" });
    const { servers, lines } = setup([r], { world: w });
    await expect(servers.serve(ctxOf(r), bun, [echo, ...ARGS], { readyLine: "echo listening" })).rejects.toThrow(/answers on another address of this environment/);
    expect(await ended(w.started[0]!)).toBe(true);
    expect(servers.pidOf("editor", "web")).toBeUndefined();
    expect(lines.some((l) => l.includes("answers on another address of this environment"))).toBe(true);
    servers.close();
  });

  test("one that exits before it is ready fails with its reason and its last lines in the log", async () => {
    const r = record("editor", { servers: [{ name: "web", program: bun }] });
    const { servers, lines } = setup([r]);
    await expect(servers.serve(ctxOf(r), bun, ["-e", "console.log('bad start'); process.exit(7)", "${tokenFile}"], { readyLine: "never" })).rejects.toThrow(/exited \(code 7\) before it was ready/);
    expect(await until(() => lines.some((l) => l.includes("its last lines")))).toBe(true);
    servers.close();
  });
});

/** A download placed by hand as the store places one: its files, and a stamp naming them (with their times, unless
 *  `old`). */
function placeDownload(home: string, pluginId: string, name: string, files: Record<string, string>, o: { old?: boolean } = {}): { sha256: string; dir: string } {
  const sha256 = createHash("sha256").update(name + JSON.stringify(files)).digest("hex");
  const dir = downloadFolder(home, pluginId, name, sha256);
  const placed: { path: string; size: number }[] = [];
  const mtimes: Record<string, number> = {};
  for (const [path, text] of Object.entries(files)) {
    const at = join(dir, "files", ...path.split("/"));
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, text, { mode: 0o644 });
    placed.push({ path, size: Buffer.byteLength(text) });
    mtimes[path] = statSync(at).mtimeMs;
  }
  writeFileSync(join(dir, DOWNLOAD_STAMP), JSON.stringify({ v: 1, name, url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip", files: placed, ...(o.old === true ? {} : { mtimes }) }));
  return { sha256, dir };
}

const posix = process.platform !== "win32";
// A program in a download is a file the engine executes directly: a script with a `#!` line here. Windows starts no
// such script, so the rows that run one are skipped there (they prove nothing on Windows).
describe("a program in the plugin's own download", () => {
  const launcher = (dir: string) => `#!/bin/sh\nexec "${bun}" "${dir}/echo.js" "$@"\n`;

  test.skipIf(!posix)("a declared download program starts as the person and its url answers", async () => {
    const home = temp("moss-servers-dl-home-");
    const sha256 = "ab".repeat(32);
    const files = join(downloadFolder(home, "editor", "server", sha256), "files");
    const placed = placeDownloadAt(home, "editor", "server", sha256, { "bin/serve.sh": launcher(files), "echo.js": ECHO });
    const r = record("editor", { servers: [{ name: "web", program: "download:server/bin/serve.sh" }] }, { server: { url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip" } });
    const { servers, world: w } = setup([r], { home, downloads: new PluginDownloads({ home }) });
    const a = await servers.serve(ctxOf(r), "download:server/bin/serve.sh", ARGS, { readyLine: "echo listening" });
    expect((await fetch(a.url, { headers: { "x-token": a.token } })).status).toBe(200);
    // It was given the execute bit; its size and time are still the ones checked.
    expect(statSync(join(placed, "files", "bin", "serve.sh")).mode & 0o100).toBe(0o100);
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
  });

  test("a download file whose size or mtime changed is refused", async () => {
    for (const change of ["size", "mtime"] as const) {
      const home = temp("moss-servers-dl-home-");
      const { sha256, dir } = placeDownload(home, "editor", "server", { "serve.sh": "#!/bin/sh\n" });
      const file = join(dir, "files", "serve.sh");
      if (change === "size") writeFileSync(file, "#!/bin/sh\necho changed\n");
      else utimesSync(file, new Date(), new Date(Date.now() + 60_000));
      const r = record("editor", { servers: [{ name: "web", program: "download:server/serve.sh" }] }, { server: { url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip" } });
      const { servers, world: w } = setup([r], { home, downloads: new PluginDownloads({ home }) });
      await expect(servers.serve(ctxOf(r), "download:server/serve.sh", ARGS, {})).rejects.toThrow(/changed since it was checked/);
      expect(w.started.length).toBe(0);
      servers.close();
    }
  });

  test("a download placed before times were recorded: its time is recorded when first asked, and a later change is refused", () => {
    const home = temp("moss-servers-dl-home-");
    const { sha256, dir } = placeDownload(home, "editor", "server", { "serve.sh": "#!/bin/sh\n" }, { old: true });
    const store = new PluginDownloads({ home });
    expect(store.program("editor", "server", { sha256 }, "serve.sh").path).toBe(join(realpathSync(join(dir, "files")), "serve.sh"));
    expect(existsSync(join(dir, ".moss-checked.json"))).toBe(true);
    utimesSync(join(dir, "files", "serve.sh"), new Date(), new Date(Date.now() + 60_000));
    expect(() => store.program("editor", "server", { sha256 }, "serve.sh")).toThrow(/changed since it was checked/);
  });

  test("a path outside the download is refused, and so is one through a link or a file it didn't place", async () => {
    const home = temp("moss-servers-dl-home-");
    const { sha256, dir } = placeDownload(home, "editor", "server", { "bin/serve.sh": "#!/bin/sh\n" });
    const store = new PluginDownloads({ home });
    expect(() => store.program("editor", "server", { sha256 }, "../x")).toThrow(/isn't a plain path/);
    expect(() => store.program("editor", "server", { sha256 }, "/etc/hosts")).toThrow(/isn't a relative path/);
    expect(() => store.program("editor", "server", { sha256 }, "bin/../bin/serve.sh")).toThrow(/isn't a plain path/);
    expect(() => store.program("editor", "server", { sha256 }, "other.sh")).toThrow(/has no file/);
    if (posix) {
      // A folder on the way swapped for a link to a copy of it.
      const copy = temp("moss-servers-dl-copy-");
      mkdirSync(join(copy, "bin"));
      writeFileSync(join(copy, "bin", "serve.sh"), "#!/bin/sh\n");
      rmSync(join(dir, "files", "bin"), { recursive: true });
      symlinkSync(join(copy, "bin"), join(dir, "files", "bin"));
      expect(() => store.program("editor", "server", { sha256 }, "bin/serve.sh")).toThrow(/leads through a link/);
    }
    // Through the server's own call: a `download:` program whose path leaves the download isn't one.
    const r = record("editor", { servers: [{ name: "web", program: "download:server/../../x" }] }, { server: { url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip" } });
    const { servers, world: w } = setup([r], { home, downloads: store });
    await expect(servers.serve(ctxOf(r), "download:server/../../x", ARGS, {})).rejects.toThrow(/isn't a file of one of its downloads/);
    expect(w.started.length).toBe(0);
    servers.close();
  });

  test("outside.run takes a download program its manifest names, checked the same way", async () => {
    const home = temp("moss-servers-dl-home-");
    const { sha256, dir } = placeDownload(home, "editor", "tools", { "tool.sh": "#!/bin/sh\n" });
    const r = record("editor", { programs: ["download:tools/tool.sh"] }, { tools: { url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip" } });
    writeFileSync(join(dir, "files", "tool.sh"), "#!/bin/sh\necho changed\n");
    const api = outsideApi({ mossHome: home, userHome: temp("moss-servers-user-"), downloads: new PluginDownloads({ home }) });
    await expect(Promise.resolve().then(() => api["outside.run"]!({ pluginId: r.id, record: r } as never, ["download:tools/tool.sh"]))).rejects.toThrow(/changed since it was checked/);
  });
});

/** As `placeDownload`, at a given hash (for a file whose text names the folder it lands in). Answers the folder. */
function placeDownloadAt(home: string, pluginId: string, name: string, sha256: string, files: Record<string, string>): string {
  const dir = downloadFolder(home, pluginId, name, sha256);
  const placed: { path: string; size: number }[] = [];
  const mtimes: Record<string, number> = {};
  for (const [path, text] of Object.entries(files)) {
    const at = join(dir, "files", ...path.split("/"));
    mkdirSync(join(at, ".."), { recursive: true });
    writeFileSync(at, text, { mode: 0o644 });
    placed.push({ path, size: Buffer.byteLength(text) });
    mtimes[path] = statSync(at).mtimeMs;
  }
  writeFileSync(join(dir, DOWNLOAD_STAMP), JSON.stringify({ v: 1, name, url: "https://example.invalid/x.zip", sha256, size: 1, unpack: "zip", files: placed, mtimes }));
  return dir;
}

test("the plugin's UI view says it serves pages only when its manifest declares a server", () => {
  const rec = (outside: Record<string, unknown>) => ({ id: "editor", name: "Editor", enabled: true, state: "running", treeHash: "sha256:x", source: "local", granted: [], folder: "/p/editor", manifest: { manifest: 1, id: "editor", name: "Editor", client: { entry: "client/index.js" }, host: { entry: "host/index.js", process: "own", outside } } });
  const view = (outside: Record<string, unknown>) => uiPluginViews({ list: () => [rec(outside)], entries: () => [] } as never)[0] as { servesPages?: unknown } | undefined;
  expect(view({ servers: [{ name: "web", program: "/usr/bin/true" }] })?.servesPages).toBe(true);
  expect(view({ programs: ["/usr/bin/true"] })?.servesPages).toBeUndefined();
  expect(view({ servers: [] })?.servesPages).toBeUndefined();
});

describe("a server whose program is a file the build staged", () => {
  // A POSIX shell script stands in for the editor's node: it starts bun on the files beside it, given by a relative path.
  const posix = process.platform !== "win32";
  function stagedTree(id: string) {
    const dir = temp("moss-servers-bundled-");
    const folder = join(dir, id, "server");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "node"), `#!/bin/sh\nexec "${bun}" "$@"\n`, { mode: 0o700 });
    writeFileSync(join(folder, "echo.js"), ECHO);
    const files = [join(folder, "node"), join(folder, "echo.js")];
    const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
    const digests = new Map(files.map((p) => [p, sha(p)]));
    const staged: StagedPrograms = { dir, digests, built: (pid) => pid === id };
    const listing = () => files.map((p) => `${p}:${statSync(p).size}:${sha(p)}`).concat(readdirSync(folder).sort()).join("|");
    return { dir, folder, files, staged, listing };
  }

  test.skipIf(!posix)("it starts from its program's folder, answers, and writes nothing in that folder", async () => {
    const r = record("editor", { servers: [{ name: "web", program: "staged:server/node" }] });
    const t = stagedTree("editor");
    const cwds: string[] = [];
    const base = world();
    const w = { ...base, spawn: (argv: readonly string[], opts: { cwd: string; env: Record<string, string> }) => { cwds.push(opts.cwd); return base.spawn(argv, opts); } };
    const { servers } = setup([r], { world: w, staged: t.staged });
    const before = t.listing();
    const answer = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    expect((await fetch(answer.url, { headers: { "x-token": answer.token } })).status).toBe(200);
    expect(cwds).toEqual([t.folder]);
    servers.close();
    expect(await ended(w.started[0]!)).toBe(true);
    expect(t.listing()).toBe(before);
  });

  test.skipIf(!posix)("a plugin that is not of the build's copy, and a file changed since staging, are refused; nothing starts", async () => {
    const r = record("editor", { servers: [{ name: "web", program: "staged:server/node" }] });
    const t = stagedTree("editor");
    const other = record("other", { servers: [{ name: "web", program: "staged:server/node" }] });
    const { servers, world: w } = setup([r, other], { staged: t.staged });
    await expect(servers.serve(ctxOf(other), "staged:server/node", ["echo.js", ...ARGS], { name: "web" })).rejects.toThrow("isn't of MOSS's verified build");
    // A first start checks every file; a second start of the unchanged folder is let through again.
    const a = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    servers.stop("editor", "web", "test");
    expect(a.url).toMatch(/^http/);
    // A file whose bytes changed (its size changed too) is hashed again and refused.
    writeFileSync(t.files[1]!, `${ECHO}\n// changed`);
    await expect(servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { name: "web" })).rejects.toThrow("echo.js isn't what the build shipped");
    expect(w.started.length).toBe(1);
    servers.close();
  });

  test("with no staged copy a staged program is refused", async () => {
    const r = record("editor", { servers: [{ name: "web", program: "staged:server/node" }] });
    const { servers, world: w } = setup([r]);
    await expect(servers.serve(ctxOf(r), "staged:server/node", [...ARGS], { name: "web" })).rejects.toThrow("isn't of MOSS's verified build");
    expect(w.started.length).toBe(0);
  });
});

describe("a server whose program is in a placed folder (registry/placed.ts)", () => {
  const posix = process.platform !== "win32";
  test.skipIf(!posix)("starts where the build's copy keeps it; before an update's rename it is stopped and has exited; the next serve starts it again", async () => {
    const r = record("editor", { servers: [{ name: "web", program: "staged:server/node" }] });
    const home = temp("moss-servers-placed-");
    const dir = join(home, "run", "bundled-plugins");
    mkdirSync(join(dir, "editor"), { recursive: true });
    const tree = join(home, "bin", "plugins", "editor");
    const folder = join(tree, "server");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "node"), `#!/bin/sh\nexec "${bun}" "$@"\n`, { mode: 0o700 });
    writeFileSync(join(folder, "echo.js"), ECHO);
    const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
    const digests = new Map([join(folder, "node"), join(folder, "echo.js")].map((p) => [p, sha(p)]));
    const staged: StagedPrograms = { dir, digests, built: (pid) => pid === "editor", inPlace: new Map([["editor", { tree, folders: ["server"] }]]) };
    const { servers, world: w, lines } = setup([r], { staged, home });
    const a = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    expect((await fetch(a.url, { headers: { "x-token": a.token } })).status).toBe(200);
    // A cold open says what its first-use check cost and how long the program took to be ready.
    expect(lines.some((l) => /editor: server web: its folder checked in \d+ ms \(2 files, 2 read and hashed, /.test(l))).toBe(true);
    expect(lines.some((l) => /editor: server web started \(pid \d+\) on 127\.0\.0\.1:\d+, ready \d+ ms after its launch/.test(l))).toBe(true);
    // A server elsewhere is not stopped; this one is, and has exited by the time the promise settles.
    expect(servers.stopUnder([join(home, "elsewhere")], "test").names).toEqual([]);
    const stop = servers.stopUnder([folder], "MOSS is updating");
    expect(stop.names).toEqual(["editor/web"]);
    await stop.exited;
    expect(await ended(w.started[0]!, 100)).toBe(true);
    expect(lines.some((l) => l.includes("server web stopped") && l.includes("MOSS is updating"))).toBe(true);
    const b = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    expect(w.started.length).toBe(2);
    expect(b.url).toMatch(/^http/);
    // The second check of the unchanged folder reads nothing.
    expect(lines.filter((l) => l.includes("its folder checked in")).at(-1)).toContain("(2 files, 0 read and hashed, 0.0 MB)");
    servers.close();
  });

  test.skipIf(!posix)("an update whose swap failed: the stopped server starts again on its port with its token, and an open panel's next request reaches it", async () => {
    const r = record("editor", { servers: [{ name: "web", program: "staged:server/node" }] });
    const home = temp("moss-servers-placed-again-");
    const dir = join(home, "run", "bundled-plugins");
    mkdirSync(join(dir, "editor"), { recursive: true });
    const tree = join(home, "bin", "plugins", "editor");
    const folder = join(tree, "server");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "node"), `#!/bin/sh\nexec "${bun}" "$@"\n`, { mode: 0o700 });
    writeFileSync(join(folder, "echo.js"), ECHO);
    const sha = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
    const digests = new Map([join(folder, "node"), join(folder, "echo.js")].map((p) => [p, sha(p)]));
    const staged: StagedPrograms = { dir, digests, built: (pid) => pid === "editor", inPlace: new Map([["editor", { tree, folders: ["server"] }]]) };
    const { servers, world: w, lines, heard } = setup([r], { staged, home });
    const a = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    const stop = servers.stopUnder([folder], "MOSS is updating");
    await stop.exited;
    // The panel's beat while it is stopped finds nothing on the port.
    expect(await fetch(a.url, { headers: { "x-token": a.token } }).then(() => true, () => false)).toBe(false);
    // The swap failed: what was stopped starts again, nothing asked of the person or the plugin.
    expect(stop.restart("the update's swap failed")).toEqual(["editor/web"]);
    await until(() => lines.some((l) => l.includes("server web started again")));
    expect(w.started.length).toBe(2);
    expect((await fetch(a.url, { headers: { "x-token": a.token } })).status).toBe(200);
    expect(heard.some((h) => h.pluginId === "editor" && h.event === OUTSIDE_SERVER_RESTARTED_EVENT)).toBe(true);
    // A serve now answers the same running server.
    const b = await servers.serve(ctxOf(r), "staged:server/node", ["echo.js", ...ARGS], { readyLine: "echo listening", name: "web" });
    expect([b.url, b.token, w.started.length]).toEqual([a.url, a.token, 2]);
    // Once MOSS is stopping, nothing starts again.
    const again = servers.stopUnder([folder], "MOSS is updating");
    await again.exited;
    servers.close();
    expect(again.restart("late")).toEqual([]);
  });
});
