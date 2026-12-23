// A bot's command on Linux while the engine writes its secrets file. The runtime's sandbox covers the file with an unreadable one mounted over
// its name (agent SDK `sandbox/linux-bwrap.ts`), and a mount belongs to the file it was put on: when another file is renamed over that name,
// the kernel takes the mount away with the old file. In the engine's first seconds this met bubblewrap halfway (run 51207666763: "Unable to
// remount destination … secrets.enc … Invalid argument"), and a bot's first command failed; a command already running lost the cover (run
// 51211860578: refused before the write, readable after it). So on Linux the store writes into the file (`private-file.ts` `writeInto`).
// The rows, on the real sandbox with a bot's own settings and the engine's own store: a command that starts while the file is being written
// runs, and the file is refused to it before, during and after the write. Nothing of the file is printed.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "../../src/bots/paths";
import { storeHomeFor } from "../../src/agent/paths";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { CORE_BRAND } from "../../src/runtime-sdk/brand";
import { EncryptedFileValues } from "../../src/secrets/moss-secret-store";

const SDK_HOME_OPTION = `${"win"}terHome`; // the runtime's own option for the product home (linux-fresh-roots.e2e.test.ts says why it is spelled so)
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A throwaway home with one bot, and a way to run its commands as its Bash runs them. */
async function botHome() {
  const e = await import("@waifucave/clover-agent-runtime/sandbox");
  if (!e.linuxSandboxReady()) throw new Error(`the runtime's sandbox can't start on this runner: ${e.sandboxUnavailableMessage()}`);
  const userDir = realpathSync(mkdtempSync(join(tmpdir(), "moss-covered-file-")));
  temps.push(userDir);
  const mossHome = join(userDir, ".moss"), temp = join(userDir, "tmp-moss"), paths = botPaths(mossHome, "luna");
  for (const d of [mossHome, temp, paths.scratch]) mkdirSync(d, { recursive: true });
  writeFileSync(join(mossHome, "settings.json"), "{}\n");
  const fence = new MossFence({ os: "linux", home: userDir, mossHome, temp });
  const caller = { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" } as const;
  const run = async (command: string): Promise<{ code: number | null | undefined; out: string }> => {
    const settings = botSandboxSettings(fence.forCaller(caller).policy(), { mossHome, userHome: userDir, level: "ask-risky", ownFolders: [paths.scratch, paths.root], pathFolders: [] });
    const inputs = e.buildHostSandboxRunInputs({
      cwd: paths.scratch, env: { PATH: "/usr/bin:/bin", HOME: userDir, TMPDIR: temp, LANG: "C.UTF-8" }, settings, writableRoots: [...(settings.filesystem?.allowWrite ?? []), paths.scratch, temp],
      home: userDir, [SDK_HOME_OPTION]: storeHomeFor(mossHome), brand: CORE_BRAND,
    } as never);
    let out = "";
    const res = await e.runCommand({ ...inputs, command, timeoutMs: 60_000, onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never) as { exitCode?: number | null };
    return { code: res.exitCode, out: out.trim() };
  };
  return { mossHome, scratch: paths.scratch, run };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const storeOf = (mossHome: string) => new EncryptedFileValues(join(mossHome, "secrets.enc"), async () => Buffer.alloc(32, 7), "key-file");
/** Says whether the file can be read, and nothing of it. */
const look = (file: string) => `if head -c 1 '${file}' >/dev/null 2>&1; then echo readable; else echo refused; fi`;

/** Commands started one after another while another process writes the file over and over (`fixtures/secrets-writer.ts`): what each came to. */
async function startedWhile(way: "store" | "replace", commands: number) {
  const h = await botHome(), file = join(h.mossHome, "secrets.enc");
  await storeOf(h.mossHome).set("dummy", "value");
  const writer = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures", "secrets-writer.ts"), file, way], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = writer.stdout.getReader();
  await reader.read(); // its first line: it writes from here on
  const came = new Map<string, number>();
  try {
    for (let i = 0; i < commands; i++) {
      const r = await h.run(look(file));
      const what = `exit ${r.code}: ${r.out.replaceAll(h.mossHome, "<home>").slice(0, 240)}`;
      came.set(what, (came.get(what) ?? 0) + 1);
    }
  } finally { writer.stdin.end(); }
  const writes = Number(new TextDecoder().decode((await reader.read()).value).trim());
  await writer.exited;
  console.log(`[covered-file] ${way}: ${writes} writes while ${commands} commands started: ${[...came].map(([k, n]) => `${n} × ${k}`).join(" | ")}`);
  return { writes, came: Object.fromEntries(came) };
}

describe.skipIf(process.platform !== "linux")("the secrets file, written by the engine while a bot's command starts or runs (Linux)", () => {
  test("written while a command runs: refused to it before and after, whatever the new length", async () => {
    const h = await botHome(), store = storeOf(h.mossHome), file = join(h.mossHome, "secrets.enc");
    await store.set("dummy", "value");
    const running = h.run(`${look(file)}; touch started; for i in $(seq 200); do [ -e written ] && break; sleep 0.05; done; ${look(file)}`);
    for (let i = 0; i < 400 && !existsSync(join(h.scratch, "started")); i++) await sleep(25);
    expect(existsSync(join(h.scratch, "started"))).toBe(true);
    for (const v of ["another, longer value", "short"]) await store.set("dummy", v);
    writeFileSync(join(h.scratch, "written"), "");
    expect(await running).toEqual({ code: 0, out: "refused\nrefused" });
    expect(await store.get("dummy")).toBe("short");
  }, 120_000);

  test("written over and over while commands start: every command runs, and the file is refused to each", async () => {
    const r = await startedWhile("store", 200);
    expect(r.writes).toBeGreaterThan(200);
    expect(r.came).toEqual({ "exit 0: refused": 200 });
  }, 240_000);

  test("the way it was, for the record: the file replaced by another over and over while commands start (printed, not judged)", async () => {
    await startedWhile("replace", 200);
  }, 240_000);
});
