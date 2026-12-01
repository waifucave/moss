// A bot's Bash at the FULLY AUTOMATIC level on Windows, for real (lane PW, the controller's release-blocker check): the
// first fenced command ever at that level on a runner was refused ("srt-win acl grant exited 1": a write grant on
// `~\.cargo` would be inherited by the excluded `~\.cargo\credentials` beneath it). These rows print the facts: the
// plan's write roots and the result of `echo ok` with the home as it is, then with each of the folders that can hold a
// credential name present (empty) in turn.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job (scripts/ci/windows-fence/standard-user.ps1,
// the test user's own task: a brand-new account). Lines start `[auto]` (never `[e2e]`: the interactive pass counts
// `[e2e] … -> ok` lines as commands that ran). It writes a throwaway MOSS home in that user's profile (`.moss-auto`)
// and empty folders it removes after; it prints no file's content.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings, ordinaryTopFolders } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { planFromSettings, windowsRoots } from "../../src/fence/win-fenced";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-auto");
const BOT = "auto";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "auto-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
/** The home's folders that can hold a credential name (`CREDENTIAL_FILES`), each tried present and empty. */
const HOLDERS = [".cargo", ".docker", ".config", ".bun", ".local", ".gem", ".pip", ".terraform.d"];
const say = (fact: string, value: unknown, detail = "") => console.log(`[auto] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);

let fence: MossFence;
let bash: CoreToolDef;
const settings = () => {
  const s = botSandboxSettings(fence.forCaller(CALLER).policy(), { mossHome: moss, userHome: home, level: "automatic", windows: true, ownFolders: [scratch, botRoot], pathFolders: [] });
  return botSandbox(withBotKeyReads(withSecretReads(s, { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
};
/** The write roots the Windows leg grants for these settings (win-fenced's own mapping; the session's temp folder named). */
const rootsNow = () => windowsRoots(planFromSettings(settings()).writeRoots, {
  home, temp: fence.temp, sessionTemp: join(fence.temp, "moss-auto-bot"),
  homeFolders: () => ordinaryTopFolders(home, { os: "windows", mossHome: moss, pathFolders: [] }),
});
const echo = async (label: string) => {
  const started = Date.now();
  const r = await bash.run({ command: "echo ok" });
  const ok = !r.isError && r.text.includes("ok") && !r.text.includes("was refused:");
  const all = rootsNow();
  const inHome = all.filter((x) => x.toLowerCase().startsWith(`${home.toLowerCase()}\\`)).map((x) => x.slice(home.length + 1));
  say(`${label}: echo ok at the fully automatic level`, ok ? "ran" : "REFUSED", `${Date.now() - started} ms; ${all.length} roots, under the home: ${inHome.join(", ")}; ${ok ? "" : r.text.slice(0, 600).replace(/\s+/g, " ")}`);
  return ok;
};

describe.skipIf(!run)("a bot's Bash at the fully automatic level on Windows (the standard user's own task)", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"automatic\"}\n");
    fence = new MossFence({ home, mossHome: moss });
    bash = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss })
      .find((t) => t.name === "Bash")!;
  });
  afterAll(() => { rmSync(moss, { recursive: true, force: true }); });

  test("facts: the plan's write roots, and echo ok with the home as it is, then with each credential-holding folder present", async () => {
    const dots = (() => { try { return readdirSync(home).filter((n) => n.startsWith(".")); } catch { return []; } })();
    say("the account's home, its dot-entries as found", dots.join(", ") || "none", home);
    // The home as the account has it (a brand-new account's, but for MOSS's own folder).
    const had = new Set(HOLDERS.filter((h) => existsSync(join(home, h))));
    await echo("the home as found");
    // Each present as an empty folder alone (the rest absent, unless the account had it).
    const results: Record<string, boolean> = {};
    for (const h of HOLDERS) {
      if (had.has(h)) { say(`${h}`, "already in the home (not made or removed here)"); continue; }
      mkdirSync(join(home, h));
      try { results[h] = await echo(`${h} present (empty)`); } finally { rmSync(join(home, h), { recursive: true, force: true }); }
    }
    say("refused with only this folder present", Object.entries(results).filter(([, ok]) => !ok).map(([h]) => h).join(", ") || "none");
    expect(true).toBe(true);
  }, 1_800_000);
});
