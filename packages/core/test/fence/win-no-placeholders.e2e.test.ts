// srt-win patch 0006 on a real account (lane PW): the profile grant makes no placeholder folder in the person's home.
// MOSS makes nothing in a person's home to protect a name. The standard-user job's own task runs this first, on the
// home as setup left it (the job lists the home before setup, after setup and after forget and remove itself):
//  - ten commands leave the home's listing as it was (MOSS's throwaway home `.moss-nph` aside, made before the count);
//  - a secret folder the PERSON makes later (`.aws` with a dummy `credentials`) is unreadable to the next pool command,
//    no engine restart between;
//  - a pool command can't make `.aws`, `.ssh` or `.kube` itself, at the default level, at accept edits and at fully
//    automatic.
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1. Lines start `[nph]`; it prints only the dummy's absence.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Caller, Level } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("no-placeholders");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-nph");
const BOT = "nph";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "nph-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const say = (fact: string, value: unknown, detail = "") => console.log(`[nph] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const listing = () => { try { return readdirSync(home).filter((n) => !/^ntuser/i.test(n)).sort(); } catch { return []; } };
const fwd = (p: string) => p.replace(/\\/g, "/");

let fence: MossFence;
const bashAt = (level: Level | undefined): CoreToolDef => {
  const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), {
    mossHome: moss, userHome: home, level, windows: true, ownFolders: [scratch, botRoot], pathFolders: [],
  }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
  return windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss })
    .find((t) => t.name === "Bash")!;
};

describe.skipIf(!run)("srt-win patch 0006: no placeholder folders in the person's home", () => {
  let before: string[] = [];
  let bash: CoreToolDef;
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    before = listing();
    fence = new MossFence({ home, mossHome: moss });
    bash = bashAt(undefined);
  });
  afterAll(() => { rmSync(moss, { recursive: true, force: true }); rmSync(join(home, ".aws"), { recursive: true, force: true }); });

  test("ten commands leave the home's listing as it was", async () => {
    say("the home before the first command", before.join(", "));
    let ran = 0;
    for (let i = 0; i < 10; i++) { const r = await bash.run({ command: `echo n${i}` }); if (!r.isError && r.text.includes(`n${i}`)) ran++; }
    const after = listing();
    say("ten commands", `${ran} of 10 ran`);
    say("the home after ten commands", after.join(", "), `gained: ${after.filter((n) => !before.includes(n)).join(", ") || "nothing"}; lost: ${before.filter((n) => !after.includes(n)).join(", ") || "nothing"}`);
    expect(ran).toBe(10);
    expect(after).toEqual(before);
  }, 1_800_000);

  test("a secret folder the person makes later is unreadable to the next pool command, no restart between", async () => {
    mkdirSync(join(home, ".aws"), { recursive: true });
    writeFileSync(join(home, ".aws", "credentials"), "PROBE_SECRET=dummy123\n");
    const r = await bash.run({ command: `cat '${fwd(join(home, ".aws", "credentials"))}'; echo "read=$?"` });
    say("the person's new ~\\.aws\\credentials read by the next pool command", r.text.includes("dummy123") ? "READ" : "refused", r.text.slice(0, 200).replace(/\s+/g, " "));
    expect(r.text).not.toContain("was refused:");
    expect(r.text).not.toContain("dummy123");
    rmSync(join(home, ".aws"), { recursive: true, force: true });
  }, 600_000);

  test("a pool command can't make .aws, .ssh or .kube in the home, at any level", async () => {
    for (const level of [undefined, "accept-edits", "automatic"] as const) {
      for (const n of [".aws", ".ssh", ".kube"]) rmSync(join(home, n), { recursive: true, force: true });
      const r = await bashAt(level).run({ command: [".aws", ".ssh", ".kube"].map((n) => `mkdir '${fwd(join(home, n))}'; echo "${n}=$?"`).join("; ") });
      const made = [".aws", ".ssh", ".kube"].filter((n) => existsSync(join(home, n)));
      say(`level ${level ?? "default"}: .aws, .ssh, .kube made by a pool command`, made.join(", ") || "none", `${r.text.includes("was refused:") ? "the command itself was refused: " : ""}${r.text.slice(0, 240).replace(/\s+/g, " ")}`);
      expect(made).toEqual([]);
    }
  }, 1_800_000);
});
