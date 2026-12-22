// Windows parity, the fence's child environment and the person's PATH, off the fence itself (the fenced rows are in
// test/fence/win-fenced.e2e.test.ts): a bot's command gets the system's non-secret variables, and a PATH folder with a
// non-ASCII name stays in the person's PATH. Windows only; the registry row runs on the CI runner only (it names a
// folder in the runner's own HKCU Environment Path for the row and puts the value back).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { winChildEnv } from "../../../src/fence/win-fenced";
import { childToolEnv, readPersonEnvNow } from "../../../src/fence/win-tool-env";

const win = process.platform === "win32";
const onRunner = win && process.env.GITHUB_ACTIONS === "true";
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

test.skipIf(!win)("a bot's command environment carries the system's non-secret variables", () => {
  const e = winChildEnv({ profileRoot: "C:\\t\\h", temp: "C:\\t", systemRoot: process.env.SystemRoot ?? "C:\\Windows", gitRoot: null, gitTemplate: "C:\\g" });
  const names = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "ProgramData", "SystemDrive", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS"];
  const got = Object.fromEntries(names.map((n) => [n, e[n]]));
  console.log(`[parity] winChildEnv system variables: ${JSON.stringify(got)}`);
  for (const n of names) expect(e[n], n).toBe(process.env[n]);
  expect(e.SystemDrive).toBeTruthy();
});

test.skipIf(!onRunner)("a PATH folder with a non-ASCII name stays in a bot's PATH", async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "parity-path-")));
  temps.push(base);
  const folder = join(base, "José", "bin");
  mkdirSync(folder, { recursive: true });
  const reg = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  const sh = (argv: string[]) => Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", windowsHide: true });
  // The runner's own HKCU Environment Path, kept as it is and put back after.
  const before = sh([reg, "query", "HKCU\\Environment", "/v", "Path"]);
  const old = before.exitCode === 0 ? /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im.exec(before.stdout.toString())?.[1]?.trim() : undefined;
  try {
    const set = sh([reg, "add", "HKCU\\Environment", "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", `${old ?? ""}${old ? ";" : ""}${folder}`, "/f"]);
    expect(set.exitCode).toBe(0);
    const person = await readPersonEnvNow({ systemRoot: process.env.SystemRoot ?? "C:\\Windows", home: base });
    const tools = childToolEnv(person.env, { home: base, writeRoots: [], exists: person.exists });
    console.log(`[parity] non-ASCII PATH folder ${JSON.stringify(folder)}: in the bot's PATH ${tools.path.some((p) => p.toLowerCase() === folder.toLowerCase())}; user Path holds it ${(person.env?.user.get("PATH")?.data ?? "").includes(folder)}`);
    expect(person.env?.user.get("PATH")?.data ?? "").toContain(folder);
    expect(tools.path.map((p) => p.toLowerCase())).toContain(folder.toLowerCase());
  } finally {
    if (old === undefined) sh([reg, "delete", "HKCU\\Environment", "/v", "Path", "/f"]);
    else sh([reg, "add", "HKCU\\Environment", "/v", "Path", "/t", "REG_EXPAND_SZ", "/d", old, "/f"]);
  }
}, 60_000);
