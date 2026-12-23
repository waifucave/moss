// A bot's command on Linux while the engine rewrites a file the sandbox covers. The runtime covers each read-denied FILE with an empty one
// mounted over its name (agent SDK `sandbox/linux-bwrap.ts`), and a mount belongs to the file it was put on: when another file is renamed over
// that name, the kernel takes the mount away with the old file. In the engine's first seconds this met bubblewrap halfway (run 51207666763:
// "Unable to remount destination … secrets.enc … Invalid argument"), and a bot's first command failed.
// The rows, on the real sandbox with a bot's own settings and the engine's own writers: a command that starts while the file is being written
// runs, and the file reads as empty to it before, during and after the write. Only sizes are read or printed.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botPaths } from "../../src/bots/paths";
import { storeHomeFor } from "../../src/agent/paths";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { CORE_BRAND } from "../../src/runtime-sdk/brand";
import { EncryptedFileValues } from "../../src/secrets/moss-secret-store";
import { updateSdkGlobalConfig, updateSdkSettings } from "../../src/sdk-files";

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
type Home = Awaited<ReturnType<typeof botHome>>;

/** The engine's writers of the files a bot's sandbox covers one by one, each with a dummy value that changes. */
const FILES: { name: string; writer(h: Home): (n: number) => Promise<void> }[] = [
  {
    name: "secrets.enc",
    writer: (h) => { const store = new EncryptedFileValues(join(h.mossHome, "secrets.enc"), async () => Buffer.alloc(32, 7), "key-file"); return (n) => store.set("dummy", `value-${n}`); },
  },
  { name: join("sdk", "settings.json"), writer: (h) => async (n) => { updateSdkSettings(h.mossHome, (s) => ({ ...s, env: { DUMMY: `value-${n}` } })); } },
  { name: join("sdk", ".moss.json"), writer: (h) => async (n) => { updateSdkGlobalConfig(h.mossHome, (s) => ({ ...s, dummy: `value-${n}` })); } },
];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(process.platform !== "linux")("a file the sandbox covers, written by the engine while a bot's command starts or runs (Linux)", () => {
  for (const f of FILES) {
    test(`${f.name}: written while a command runs, it reads as empty before and after`, async () => {
      const h = await botHome();
      const write = f.writer(h), file = join(h.mossHome, f.name);
      await write(0);
      expect(statSync(file).size).toBeGreaterThan(0);
      const running = h.run(`wc -c < '${file}'; touch started; for i in $(seq 200); do [ -e written ] && break; sleep 0.05; done; wc -c < '${file}'`);
      for (let i = 0; i < 400 && !existsSync(join(h.scratch, "started")); i++) await sleep(25);
      expect(existsSync(join(h.scratch, "started"))).toBe(true);
      await write(1);
      writeFileSync(join(h.scratch, "written"), "");
      const r = await running;
      console.log(`[covered-file] ${f.name} written while a command ran: exit ${r.code}, bytes read before and after: ${r.out.replace(/\s+/g, " ").slice(0, 200)}`);
      expect(r).toEqual({ code: 0, out: "0\n0" });
    }, 120_000);

    test(`${f.name}: written over and over while commands start, every command runs and reads it as empty`, async () => {
      const h = await botHome();
      const write = f.writer(h), file = join(h.mossHome, f.name);
      await write(0);
      let writing = true, writes = 0;
      const writer = (async () => { while (writing) { await write(++writes); await sleep(0); } })();
      const odd: string[] = [];
      const COMMANDS = 150;
      for (let i = 0; i < COMMANDS; i++) {
        const r = await h.run(`wc -c < '${file}'`);
        if (r.code !== 0 || r.out !== "0") odd.push(`exit ${r.code}: ${r.out.slice(0, 260)}`);
      }
      writing = false;
      await writer;
      console.log(`[covered-file] ${f.name}: ${writes} writes while ${COMMANDS} commands started; ${odd.length} did not run or read it: ${[...new Set(odd.map((o) => o.replaceAll(h.mossHome, "<home>")))].slice(0, 4).join(" | ")}`);
      expect(writes).toBeGreaterThan(COMMANDS / 10);
      expect(odd).toEqual([]);
    }, 240_000);
  }
});
