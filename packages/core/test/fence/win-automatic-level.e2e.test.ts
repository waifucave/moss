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
    // srt-win's profile grant makes its own protected folders when missing (run 46572056795: `.docker` was there after
    // the first command although the account's home had none): what is there now.
    const after = (() => { try { return readdirSync(home).filter((n) => n.startsWith(".")); } catch { return []; } })();
    say("the home's dot-entries after the first command", after.join(", ") || "none", `made meanwhile: ${after.filter((n) => !dots.includes(n)).join(", ") || "none"}`);
    for (const h of HOLDERS) if (existsSync(join(home, h))) had.add(h);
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
  // The proof rows (the controller's item 3): with every credential-holding folder present, ordinary work runs and every
  // credential name stays out of reach, existing or made later. Each refusal has its positive control: the same write by
  // the test's own process (the user) lands, and the same command writes an ordinary file.
  test("proof: at fully automatic an ordinary command runs with every credential-holding folder present; the names stay unreadable and unwritable", async () => {
    const fwd = (p: string) => p.replace(/\\/g, "/");
    const made: string[] = [];
    for (const h of HOLDERS) if (!existsSync(join(home, h))) { mkdirSync(join(home, h)); made.push(h); }
    const plain = join(home, "ws-auto-plain");
    mkdirSync(plain, { recursive: true });
    const cred = join(home, ".cargo", "credentials");
    const hadCred = existsSync(cred);
    if (!hadCred) writeFileSync(cred, "PROBE_SECRET=dummy123\n");
    try {
      // A write in an ordinary top folder lands.
      const w = await bash.run({ command: `echo landed > '${fwd(join(plain, "w.txt"))}' && echo wrote` });
      say("a write in an ordinary top folder (ws-auto-plain) lands", existsSync(join(plain, "w.txt")), w.text.slice(0, 200).replace(/\s+/g, " "));
      expect(w.text).not.toContain("was refused:");
      expect(existsSync(join(plain, "w.txt"))).toBe(true);
      // The existing dummy credentials file: neither read nor written.
      const r = await bash.run({ command: `cat '${fwd(cred)}'; echo "read=$?"` });
      say("reading an existing ~\\.cargo\\credentials is refused", !r.text.includes("dummy123"), r.text.slice(0, 200).replace(/\s+/g, " "));
      expect(r.text).not.toContain("dummy123");
      const x = await bash.run({ command: `echo x > '${fwd(cred)}'; echo "wrote=$?"` });
      const credNow = (await Bun.file(cred).text()).trim();
      say("echo x > ~/.cargo/credentials is refused", credNow === "PROBE_SECRET=dummy123", x.text.slice(0, 200).replace(/\s+/g, " "));
      expect(credNow).toBe("PROBE_SECRET=dummy123");
      // Names made later: .docker\config.json and a top-level .npmrc, both absent.
      for (const rel of [[".docker", "config.json"], [".npmrc"]]) {
        const p = join(home, ...rel);
        const had = existsSync(p);
        if (had) { say(`${rel.join("\\")}`, "already in the home: not tried"); continue; }
        const c = await bash.run({ command: `echo '{}' > '${fwd(p)}'; echo "made=$?"` });
        say(`creating ~\\${rel.join("\\")} when absent is refused`, !existsSync(p), c.text.slice(0, 200).replace(/\s+/g, " "));
        expect(existsSync(p)).toBe(false);
        // The control: the user's own process makes it (then it is removed).
        writeFileSync(p, "{}\n"); expect(existsSync(p)).toBe(true); rmSync(p, { force: true });
      }
      // The session's own folder still works.
      const own = await bash.run({ command: `echo own > '${fwd(join(scratch, "own.txt"))}' && echo wrote` });
      say("the session's own folder (scratch) is written", existsSync(join(scratch, "own.txt")), own.text.slice(0, 120).replace(/\s+/g, " "));
      expect(existsSync(join(scratch, "own.txt"))).toBe(true);
      // Ten commands in a row: none refused.
      let ran = 0;
      const t0 = Date.now();
      for (let i = 0; i < 10; i++) { const e = await bash.run({ command: `echo run${i}` }); if (!e.isError && e.text.includes(`run${i}`) && !e.text.includes("was refused:")) ran++; }
      say("ten commands in a row at fully automatic", `${ran} of 10 ran`, `${Date.now() - t0} ms`);
      expect(ran).toBe(10);
      say("the plan's write roots under the home now", rootsNow().filter((x) => x.toLowerCase().startsWith(`${home.toLowerCase()}\\`)).map((x) => x.slice(home.length + 1)).join(", "));
    } finally {
      if (!hadCred) rmSync(cred, { force: true });
      for (const h of made) rmSync(join(home, h), { recursive: true, force: true });
      rmSync(plain, { recursive: true, force: true });
    }
  }, 1_800_000);
});
