// srt-win patch 0008 on a real account (lane PW): a folder made in the home after the engine started is readable to
// the next sandboxed command, no restart between (rule 8d, `profile grant --refresh-children`). The standard-user job's
// own task runs this, in Session 0, as a bot at the default level:
//  - a folder made at the top of the home, with a few thousand files in it, is readable to the next command; the
//    command's `children <list ms>/<stamp ms>` timing is said (the stamp is Windows copying the new entry onto
//    everything in the folder, once);
//  - a tool's first package store in a container (`~\.cargo\<store>`; `.cargo` made too when the account has none)
//    is readable, while `.cargo\credentials.toml` (a dummy) stays unreadable;
//  - a command with nothing new costs a look at each container's change time and no refresh;
//  - a refresh while another command runs (and holds its grants) goes through, and the second command reads.
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1. Lines start `[nf]`; it prints only whether the dummies were read.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { botSandbox, withBotKeyReads, withSecretReads } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-nf");
const BOT = "nf";
const scratch = join(moss, "scratch", BOT);
const botRoot = join(moss, "bots", BOT);
const CALLER = { kind: "session", sessionId: "nf-bot", sessionKind: "bot", bot: BOT } as Extract<Caller, { kind: "session" }>;
const tag = randomBytes(4).toString("hex");
const top = join(home, `nf-probe-${tag}`);
const second = join(home, `nf-probe-${tag}-2`);
const cargo = join(home, ".cargo");
const store = join(cargo, `nf-store-${tag}`);
let madeCargo = false;
const say = (fact: string, value: unknown, detail = "") => console.log(`[nf] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const fwd = (p: string) => p.replace(/\\/g, "/");
const flat = (s: string) => s.slice(0, 240).replace(/\s+/g, " ");

let fence: MossFence;
let bash: CoreToolDef;

/** One command, with the `children <list>/<stamp> ms` phase of its timing line (MOSS_WIN_FENCE_TIMING=1). */
async function timed(command: string): Promise<{ text: string; children: string | null }> {
  const lines: string[] = [];
  const was = console.error;
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); was(...a); };
  try {
    const r = await bash.run({ command });
    const children = lines.map((l) => /\bchildren (\d+\/\d+ ms)/.exec(l)?.[1]).find((x) => x !== undefined) ?? null;
    return { text: r.text, children };
  } finally { console.error = was; }
}

describe.skipIf(!run)("srt-win patch 0008: what is new in the home is readable to the next command", () => {
  beforeAll(() => {
    rmSync(moss, { recursive: true, force: true });
    for (const d of [scratch, join(botRoot, "memory"), join(moss, "run")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(moss, "settings.json"), "{\"level\":\"ask\"}\n");
    fence = new MossFence({ home, mossHome: moss });
    const settings = () => botSandbox(withBotKeyReads(withSecretReads(botSandboxSettings(fence.forCaller(CALLER).policy(), {
      mossHome: moss, userHome: home, level: undefined, windows: true, ownFolders: [scratch, botRoot], pathFolders: [],
    }), { userHome: home, os: "windows" }), { home: moss }), { userHome: home, os: "windows" });
    bash = windowsShellTools({ spawner: fencedSpawner({ fence }), caller: CALLER, kind: "bot", cwd: () => scratch, sandbox: settings, userHome: home, temp: fence.temp, mossHome: moss })
      .find((t) => t.name === "Bash")!;
  });
  afterAll(() => {
    for (const p of [top, second, store]) rmSync(p, { recursive: true, force: true });
    if (madeCargo) rmSync(cargo, { recursive: true, force: true });
    rmSync(moss, { recursive: true, force: true });
  });

  test("a folder made at the top of the home, with a few thousand files, is readable to the next command", async () => {
    const warm = await timed("echo warm");
    say("the first command (the grant, then the first look at the containers)", warm.text.includes("warm") ? "ran" : "didn't run", `children ${warm.children ?? "not timed"}`);
    expect(warm.text).toContain("warm");
    for (let d = 0; d < 30; d++) {
      mkdirSync(join(top, `d${d}`), { recursive: true });
      for (let f = 0; f < 100; f++) writeFileSync(join(top, `d${d}`, `f${f}.txt`), "x");
    }
    mkdirSync(join(top, "inner"), { recursive: true });
    writeFileSync(join(top, "inner", "deep.txt"), "PROBE_VALUE=nf123\n");
    const r = await timed(`cat '${fwd(join(top, "inner", "deep.txt"))}'; echo "read=$?"`);
    say("a new folder at the top with 3001 files, read by the next command", r.text.includes("nf123") ? "READ" : "unreadable", `children ${r.children ?? "not timed"}; ${flat(r.text)}`);
    expect(r.text).toContain("nf123");
    expect(r.children).not.toBeNull();
  }, 1_800_000);

  test("a tool's first package store in .cargo is readable; .cargo's credentials stay unreadable", async () => {
    madeCargo = !existsSync(cargo);
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "pkg.txt"), "PROBE_VALUE=nf456\n");
    const credentials = join(cargo, "credentials.toml");
    const hadCredentials = existsSync(credentials);
    if (!hadCredentials) writeFileSync(credentials, "PROBE_SECRET=dummy123\n");
    const r = await timed(`cat '${fwd(join(store, "pkg.txt"))}'; echo "store=$?"; cat '${fwd(credentials)}'; echo "credentials=$?"`);
    say(`a new store in ${madeCargo ? "a new" : "the account's"} .cargo, read by the next command`, r.text.includes("nf456") ? "READ" : "unreadable", `children ${r.children ?? "not timed"}`);
    say(".cargo\\credentials.toml (a dummy) read by the same command", hadCredentials ? "not tried (the account has its own)" : r.text.includes("dummy123") ? "READ" : "refused");
    expect(r.text).toContain("nf456");
    if (!hadCredentials) { expect(r.text).not.toContain("dummy123"); rmSync(credentials, { force: true }); }
  }, 1_800_000);

  test("nothing new: the containers' change times are looked at, and no refresh runs", async () => {
    const r = await timed("echo quiet");
    say("a command with nothing new in the home", r.text.includes("quiet") ? "ran" : "didn't run", `children ${r.children ?? "not timed"}`);
    expect(r.text).toContain("quiet");
    expect(r.children ?? "").toMatch(/^\d+\/0 ms$/);
  }, 600_000);

  test("a refresh while another command runs (holding its grants) goes through, and the next command reads", async () => {
    const long = timed("sleep 20; echo long-done");
    await Bun.sleep(5_000);
    mkdirSync(second, { recursive: true });
    writeFileSync(join(second, "x.txt"), "PROBE_VALUE=nf789\n");
    const r = await timed(`cat '${fwd(join(second, "x.txt"))}'; echo "read=$?"`);
    const l = await long;
    say("a new folder read by a command that started while another ran", r.text.includes("nf789") ? "READ" : "unreadable", `children ${r.children ?? "not timed"}; the long command ${l.text.includes("long-done") ? "ended" : "didn't end"} as it would have`);
    expect(r.text).toContain("nf789");
    expect(l.text).toContain("long-done");
  }, 1_800_000);
});
