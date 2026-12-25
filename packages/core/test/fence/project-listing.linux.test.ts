// A coding session's command on Linux leaves the person's project as it was: nothing of MOSS's stands in it before, while or after the command runs. The
// runtime's sandbox covers protected names by mounting over them, and a name that isn't there needs a place to mount on: this says whether one is seen.
// The rows, on the real sandbox with a coding session's own settings: the project's listing is the same before, during and after a command, in a folder
// with a git repository and in a plain one. What differs is printed by name and kind.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storeHomeFor } from "../../src/agent/paths";
import { codeSessionSandbox } from "../../src/agents/moss-code/backend";
import { MossFence } from "../../src/fence/fence";
import { CORE_BRAND } from "../../src/runtime-sdk/brand";

const SDK_HOME_OPTION = `${"win"}terHome`; // the runtime's own option for the product home (linux-fresh-roots.e2e.test.ts says why it is spelled so)
const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Everything in a folder, hidden names included: its path and what it is. */
const listing = (root: string): string[] => readdirSync(root, { recursive: true }).map(String).sort().map((p) => {
  const s = lstatSync(join(root, p), { throwIfNoEntry: false });
  return `${p} (${s === undefined ? "gone" : s.isDirectory() ? "folder" : s.isSymbolicLink() ? "link" : s.isFile() ? `file, ${s.size} bytes` : "other"})`;
});
/** What `now` has more or less than `before`. */
const differs = (before: readonly string[], now: readonly string[]) => ({ more: now.filter((x) => !before.includes(x)), less: before.filter((x) => !now.includes(x)) });

/** A throwaway home with a project in it, and a way to run a command there as a coding session's Bash runs it. */
async function projectHome(git: boolean) {
  const e = await import("@waifucave/clover-agent-runtime/sandbox");
  if (!e.linuxSandboxReady()) throw new Error(`the runtime's sandbox can't start on this runner: ${e.sandboxUnavailableMessage()}`);
  const userDir = realpathSync(mkdtempSync(join(tmpdir(), "moss-project-listing-")));
  temps.push(userDir);
  const mossHome = join(userDir, ".moss"), temp = join(userDir, "tmp-moss"), project = join(userDir, "work", "shop");
  for (const d of [mossHome, temp, join(project, "src")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(mossHome, "settings.json"), "{}\n");
  writeFileSync(join(project, "README.md"), "a project\n");
  if (git) expect(Bun.spawnSync(["git", "init", "-q", project], { env: { PATH: "/usr/bin:/bin", HOME: userDir } }).exitCode).toBe(0);
  const fence = new MossFence({ os: "linux", home: userDir, mossHome, temp });
  const settings = codeSessionSandbox(fence.forCaller({ kind: "session", sessionId: "s_listing", sessionKind: "agent" }).policy(), project);
  const run = async (command: string): Promise<{ code: number | null | undefined; out: string }> => {
    const inputs = e.buildHostSandboxRunInputs({
      cwd: project, env: { PATH: "/usr/bin:/bin", HOME: userDir, TMPDIR: temp, LANG: "C.UTF-8" }, settings, writableRoots: [...(settings.filesystem?.allowWrite ?? []), project, temp],
      home: userDir, [SDK_HOME_OPTION]: storeHomeFor(mossHome), brand: CORE_BRAND,
    } as never);
    let out = "";
    const res = await e.runCommand({ ...inputs, command, timeoutMs: 60_000, onStdout: (c: Buffer) => { out += c.toString(); }, onStderr: (c: Buffer) => { out += c.toString(); } } as never) as { exitCode?: number | null };
    return { code: res.exitCode, out: out.trim() };
  };
  return { project, temp, run };
}

describe.skipIf(process.platform !== "linux")("a coding session's command leaves the project's listing as it was (Linux)", () => {
  for (const git of [true, false]) test(git ? "in a git repository" : "in a plain folder", async () => {
    const h = await projectHome(git), before = listing(h.project);
    // It says that it runs in the temp folder, not in the project, and waits there until the listing was read.
    const running = h.run(`cat README.md; touch "$TMPDIR/started"; for i in $(seq 200); do [ -e "$TMPDIR/seen" ] && break; sleep 0.05; done`);
    for (let i = 0; i < 400 && !existsSync(join(h.temp, "started")); i++) await Bun.sleep(25);
    const ran = existsSync(join(h.temp, "started")), during = differs(before, listing(h.project));
    writeFileSync(join(h.temp, "seen"), "");
    const ended = await running, after = differs(before, listing(h.project));
    console.log(`[project-listing] ${git ? "git" : "plain"}: during ${JSON.stringify(during)} after ${JSON.stringify(after)}`);
    expect([ran, ended]).toEqual([true, { code: 0, out: "a project" }]);
    expect({ during, after }).toEqual({ during: { more: [], less: [] }, after: { more: [], less: [] } });
  }, 120_000);
});
