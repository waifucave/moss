// The web servers of a session's folder: which programs listen where, read from what each system prints, and really looked for once on this one: a server in the
// folder is found, one beside it isn't, and a port that speaks something else isn't offered as a page.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldersOfLsof, listenersOfLsof, listenersOfNetstat, listenersOfProc, serversIn, speaks } from "../work/listening";

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-listening-")));
const started: { kill(): void; exited: Promise<number> }[] = [];
// Its programs ended first: Windows keeps a folder a program still works in.
afterAll(async () => { for (const p of started) p.kill(); await Promise.all(started.map((p) => p.exited)); rmSync(root, { recursive: true, force: true }); });

test("lsof: the listeners with their programs, and where each works", () => {
  expect(listenersOfLsof("p71\ncnode\nf23\nn*:5173\nf24\nn[::1]:5173\np90\ncpostgres\nf7\nn127.0.0.1:5432\n")).toEqual([
    { port: 5173, pid: 71, program: "node" }, { port: 5173, pid: 71, program: "node" }, { port: 5432, pid: 90, program: "postgres" }]);
  expect([...foldersOfLsof("p71\nfcwd\nn/code/app\np90\nfcwd\nn/var/db\n")]).toEqual([[71, "/code/app"], [90, "/var/db"]]);
});

test("/proc/net/tcp: only what listens, by its socket", () => {
  const text = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
    + "   0: 0100007F:1435 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1 0000000000000000 100 0 0 10 0\n"
    + "   1: 0100007F:1435 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 4243 1 0000000000000000 100 0 0 10 0\n";
  expect([...listenersOfProc(text)]).toEqual([[4242, 5173]]);
});

test("Windows: what listens in any language, and the programs whose command line names the folder, not one whose name only starts like it", async () => {
  const netstat = "\r\nAktive Verbindungen\r\n\r\n  Proto  Lokale Adresse         Remoteadresse          Status           PID\r\n"
    + "  TCP    0.0.0.0:5173           0.0.0.0:0              ABHÖREN          71\r\n  TCP    [::1]:3000             [::]:0                 ABHÖREN          72\r\n"
    + "  TCP    127.0.0.1:5173         127.0.0.1:50000        HERGESTELLT      71\r\n  TCP    127.0.0.1:8000         0.0.0.0:0              ABHÖREN          73\r\n";
  expect(listenersOfNetstat(netstat)).toEqual([{ port: 5173, pid: 71 }, { port: 3000, pid: 72 }, { port: 8000, pid: 73 }]);
  const rows = [{ ProcessId: 71, Name: "node.exe", CommandLine: "\"node\" \"C:\\Code\\App\\node_modules\\vite\\bin\\vite.js\"" }, { ProcessId: 72, Name: "node.exe", CommandLine: "node C:\\code\\app-two\\server.js" }, { ProcessId: 73, Name: "python.exe", CommandLine: null }];
  const found = await serversIn("C:\\code\\app", { platform: "win32", run: async (cmd) => (cmd === "netstat" ? netstat : JSON.stringify(rows)), speaks: async () => "http" });
  expect(found).toEqual([{ port: 5173, pid: 71, program: "node", scheme: "http" }]);
});

test("Windows: a command line that names the folder as it was opened (a short name, a junction) still counts", async () => {
  mkdirSync(join(root, "kept", "app"), { recursive: true });
  const opened = join(root, "opened");
  symlinkSync(join(root, "kept"), opened, "junction");
  const netstat = "  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       71\r\n";
  const rows = [{ ProcessId: 71, Name: "node.exe", CommandLine: `node ${join(opened, "app", "server.js")}` }];
  const found = await serversIn(join(opened, "app"), { platform: "win32", run: async (cmd) => (cmd === "netstat" ? netstat : JSON.stringify(rows)), speaks: async () => "http" });
  expect(found.map((x) => x.port)).toEqual([5173]);
});

test("Windows: the question of which programs these are is given half a minute, every other the usual limit", async () => {
  const limits: Record<string, number | undefined> = {};
  await serversIn("C:\\code\\app", { platform: "win32", run: async (cmd, _args, limitMs) => { limits[cmd] = limitMs; return cmd === "netstat" ? "  TCP    0.0.0.0:5173    0.0.0.0:0    LISTENING    71\r\n" : "[]"; }, speaks: async () => "http" });
  expect(limits).toEqual({ netstat: undefined, "powershell.exe": 30_000 });
});

test("nothing that can be asked: no servers, and no error", async () => {
  expect(await serversIn(root, { platform: "darwin", run: async () => { throw new Error("no lsof"); } })).toEqual([]);
});

/** A program of its own that listens in `folder`; resolves with its port. */
async function program(folder: string, code: string): Promise<number> {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "run.ts"), code);
  const p = Bun.spawn([process.execPath, join(folder, "run.ts")], { cwd: folder, stdout: "pipe", stderr: "ignore", env: { PATH: process.env.PATH ?? "", HOME: root, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) } });
  started.push(p);
  const got = await p.stdout.getReader().read();
  return Number(new TextDecoder().decode(got.value).trim());
}

test("looked for on this system: the page server of the folder, not the one beside it, and not a port that serves no pages", async () => {
  const page = `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hello") }); console.log(s.port);`;
  const app = join(root, "app");
  const mine = await program(join(app, "web"), page);
  await program(join(root, "app-two"), page);
  const other = await program(join(app, "db"), `const s = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { open(c) { c.write("ready for queries\\n"); }, data() {} } }); console.log(s.port);`);
  expect([await speaks(mine), await speaks(other)]).toEqual(["http", undefined]);
  const found = await serversIn(app);
  expect(found.map((s) => [s.port, s.scheme])).toEqual([[mine, "http"]]);
  expect(found[0]!.program.length).toBeGreaterThan(0);
}, 60_000);

test("looked for on this system: a folder named in other letters has its page server found", async () => {
  // As an engine started at login is: no locale of its own.
  const locale = ["LANG", "LC_ALL", "LC_CTYPE"].map((k) => [k, process.env[k]] as const);
  for (const [k] of locale) delete process.env[k];
  try {
    const app = join(root, "проект 日本 Zoë");
    const mine = await program(join(app, "web"), `const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hello") }); console.log(s.port);`);
    expect((await serversIn(app)).map((s) => s.port)).toEqual([mine]);
  } finally {
    for (const [k, v] of locale) if (v !== undefined) process.env[k] = v;
  }
}, 60_000);
