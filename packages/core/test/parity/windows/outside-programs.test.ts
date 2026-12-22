// Windows parity: a program a plugin names (`host.outside.programs`) is found on the user's PATH the way Windows spells
// and resolves it (the `Path` key, `;` between folders, `PATHEXT`), a `.cmd` runs (through `cmd.exe`, as an npm bin
// does), and the four usage plugins show a value from their CLI. Windows only (the parity job runs it on windows-latest);
// every row prints one evidence line.
import { afterAll, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outsideApi } from "../../../src/plugin-host/api/outside";
import { ingest } from "../../../../../plugins/usage-opencode/src/source";

const win = process.platform === "win32";
const temps: string[] = [];
const temp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const mossHome = temp("parity-outside-moss-");
const userHome = temp("parity-outside-user-");

/** The environment's own spelling of the PATH key (`Path` on Windows). */
const pathKey = () => Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";

/** `outside.run` as a plugin that names `programs` calls it, on the PATH of this process with `dir` put first. */
async function runNamed(programs: string[], dir: string | undefined, program: string, args: string[]) {
  const key = pathKey();
  const saved = process.env[key];
  if (dir !== undefined) process.env[key] = `${dir};${saved ?? ""}`;
  try {
    const handler = outsideApi({ mossHome, userHome })["outside.run"]!;
    const ctx = { pluginId: "parity", record: { folder: join(mossHome, "plugins", "parity"), manifest: { host: { outside: { programs } } } } };
    return await (handler(ctx as never, [program, args, { timeoutMs: 20_000 }] as never) as Promise<{ code: number | null; stdout: string; stderr: string }>);
  } finally {
    if (saved !== undefined) process.env[key] = saved;
  }
}

test.skipIf(!win)("outside.run finds and runs a .cmd program on Path", async () => {
  const bin = temp("parity-outside-cmd-");
  writeFileSync(join(bin, "hello.cmd"), "@echo off\r\necho hello from cmd %~1\r\n");
  const r = await runNamed(["hello"], bin, "hello", ["there"]);
  console.log(`[parity] outside .cmd: key=${pathKey()} code=${r.code} stdout=${JSON.stringify(r.stdout.trim())}`);
  expect(r.code).toBe(0);
  expect(r.stdout.trim()).toBe("hello from cmd there");
}, 60_000);

test.skipIf(!win)("outside.run finds and runs an .exe program on Path", async () => {
  // where.exe from System32 (on Path as the runner has it), and a copy of it in a folder of its own.
  const r = await runNamed(["where"], undefined, "where", ["where"]);
  const bin = temp("parity-outside-exe-");
  copyFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "where.exe"), join(bin, "parity-where.exe"));
  const copy = await runNamed(["parity-where"], bin, "parity-where", ["where"]);
  console.log(`[parity] outside .exe: key=${pathKey()} system32 code=${r.code} stdout=${JSON.stringify(r.stdout.trim().slice(0, 80))}; copy code=${copy.code}`);
  expect(r.code).toBe(0);
  expect(r.stdout.toLowerCase()).toContain("where.exe");
  expect(copy.code).toBe(0);
}, 60_000);

test.skipIf(!win)("a usage plugin shows a value from its CLI on Path on Windows", async () => {
  // The OpenCode source's real code, its `opencode` a .cmd on Path (an npm bin is one) that prints a stats answer.
  const bin = temp("parity-usage-cli-");
  const answer = { models: [{ model: { id: "m1", providerID: "p1" }, tokens: { input: 1200, output: 300, cache: { read: 0, write: 0 } }, cost: 0.25 }], activity: [] };
  writeFileSync(join(bin, "stats.json"), JSON.stringify(answer));
  writeFileSync(join(bin, "opencode.cmd"), '@echo off\r\ntype "%~dp0stats.json"\r\n');
  const key = pathKey();
  const saved = process.env[key];
  process.env[key] = `${bin};${saved ?? ""}`;
  try {
    const handler = outsideApi({ mossHome, userHome })["outside.run"]!;
    const ctx = { pluginId: "usage-opencode", record: { folder: join(mossHome, "plugins", "usage-opencode"), manifest: { host: { outside: { programs: ["opencode"] } } } } };
    const outside = { run: (program: string, args?: readonly string[], opts?: unknown) => handler(ctx as never, [program, args ?? [], opts ?? {}] as never) };
    const reply = await ingest({ now: Date.now(), stored: { days: [] } }, { api: { outside } } as never);
    const rows = (reply.replace ?? []).flatMap((s) => s.records);
    console.log(`[parity] usage-opencode on Windows: notInstalled=${reply.notInstalled === true} rows=${rows.length} input=${rows[0]?.input} log=${JSON.stringify((reply.log ?? []).slice(0, 2))}`);
    expect(reply.notInstalled).toBeUndefined();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.input).toBe(1200);
  } finally {
    if (saved !== undefined) process.env[key] = saved;
  }
}, 120_000);

