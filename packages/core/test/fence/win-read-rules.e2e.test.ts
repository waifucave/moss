// The person's Read deny rules in a coding session's shell on Windows, for real (lane PW2): the rules are mapped by the
// runtime's own `ruleSandboxPathsFor` and held for each command by the Windows fence, as the runtime's sandbox holds them on
// macOS and Linux. Every refusal has its control (the same read, without the rule, lands), and a bot's Bash, which has no
// rules source yet, reads what a coding session may not.
//
// Runs only on Windows with MOSS_WIN_FENCE_E2E=1, in the standard-user job's rows part (scripts/ci/windows-fence/standard-user.ps1).
// Lines start `[rr]` (never `[e2e]`: the interactive pass counts `[e2e] … -> ok` lines as commands that ran). It writes dummy
// files (`PROBE_SECRET=dummy-rrN`, nothing real) in folders of its own at the account's home and removes them after.
import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, win32 } from "node:path";
import type { Caller } from "@waifucave/moss-protocol";
import { MossFence } from "../../src/fence/fence";
import { fencedSpawner } from "../../src/fence/fenced-process";
import { botSandbox } from "../../src/runtime-sdk/turn-loop/driver";
import { windowsShellTools } from "../../src/fence/win-shell-tools";
import { NO_PERSON_READ_RULES, personReadRulesFromRules, type PersonReadRules } from "../../src/fence/win-read-rules";
import { windowsGrantsSettled } from "../../src/fence/win-fenced";
import type { CoreToolDef } from "../../src/runtime-sdk/turn-loop/servers";
import { partRows } from "./win-parts";

const run = process.platform === "win32" && process.env.MOSS_WIN_FENCE_E2E === "1";
/** This run's part of the rows (win-parts.ts says which). */
const test = partRows("read-rules");
const home = process.env.USERPROFILE ?? "C:\\Users\\nobody";
const moss = join(home, ".moss-rr");
const CODING = { kind: "session", sessionId: "rr-code", sessionKind: "coding" } as Extract<Caller, { kind: "session" }>;
const CODING2 = { kind: "session", sessionId: "rr-code2", sessionKind: "coding" } as Extract<Caller, { kind: "session" }>;
const BOT = { kind: "session", sessionId: "rr-bot", sessionKind: "bot", bot: "rrbot" } as Extract<Caller, { kind: "session" }>;
const proj = join(home, "rr-proj");
const priv = join(home, "rr-private");
const plain = join(home, "rr-plain");
const held = join(home, "rr-held");
const work = join(held, "work");
const late = join(home, "rr-late");
const via = join(home, "rr-via");
const fwd = (p: string) => p.replace(/\\/g, "/");
const say = (fact: string, value: unknown, detail = "") => console.log(`[rr] ${fact}: ${String(value)}${detail ? ` (${detail})` : ""}`);
const flat = (t: string) => t.replace(/\s+/g, " ").slice(0, 300);

let fence: MossFence;
let rules: PersonReadRules = NO_PERSON_READ_RULES;
let roots: string[] = [];
let cwdNow = proj;
const told: { kind: string; text: string }[] = [];
let coding: CoreToolDef, codingPs: CoreToolDef, bot: CoreToolDef, coding2: CoreToolDef;
const gen = join(proj, "secrets", "gen");
let roots2: string[] = [gen];
/** The rules as a settings file's text gives them, through the runtime's own mapping, anchored as a session's are. */
const rulesOf = (...text: string[]) => personReadRulesFromRules(text, { cwd: proj, home, sourceHome: join(moss, "sdk") });
const sandbox = () => {
  const pol = fence.forCaller(CODING).policy();
  return botSandbox({ filesystem: { allowWrite: roots, denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
};
const sandbox2 = () => {
  const pol = fence.forCaller(CODING2).policy();
  return botSandbox({ filesystem: { allowWrite: roots2, denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
};
const botSandboxNow = () => {
  const pol = fence.forCaller(BOT).policy();
  return botSandbox({ filesystem: { allowWrite: [join(moss, "scratch", "rrbot")], denyWrite: [...pol.denyWrite], denyRead: [...pol.denyRead] } }, { userHome: home, os: "windows" });
};
const put = (p: string, text: string) => { mkdirSync(win32.dirname(p), { recursive: true }); writeFileSync(p, text); };
const cat = async (tool: CoreToolDef, p: string) => (await tool.run({ command: `cat '${fwd(p)}'; echo "rc=$?"` })).text;

describe.skipIf(!run)("the person's Read deny rules in a coding session's Bash on Windows (the standard user's own task)", () => {
  beforeAll(() => {
    for (const d of [moss, proj, priv, plain, held, late, via]) rmSync(d, { recursive: true, force: true });
    for (const d of [join(moss, "scratch", "rrbot"), join(moss, "bots", "rrbot", "memory"), join(moss, "run"), proj, priv, plain, work]) mkdirSync(d, { recursive: true });
    put(join(priv, "secret.txt"), "PROBE_SECRET=dummy-rr1\n");
    put(join(plain, "ok.txt"), "plain-rr0\n");
    put(join(work, "f.txt"), "PROBE_SECRET=dummy-rr2\n");
    put(join(proj, ".rr-env"), "PROBE_SECRET=dummy-rr3\n");
    put(join(proj, "sub", ".rr-env"), "PROBE_SECRET=dummy-rr4\n");
    put(join(proj, "other.txt"), "other-rr5\n");
    fence = new MossFence({ home, mossHome: moss });
    const spawner = fencedSpawner({ fence });
    const codingTools = windowsShellTools({
      spawner, caller: CODING, kind: "side-thread", cwd: () => cwdNow, sandbox, userHome: home, temp: fence.temp, mossHome: moss,
      personReadRules: () => rules, onPersonReadRules: (n) => told.push(n),
    });
    coding = codingTools.find((t) => t.name === "Bash")!;
    codingPs = codingTools.find((t) => t.name === "PowerShell")!;
    // A second coding session, with no rules of its own, whose only root is a folder inside the first one's project.
    coding2 = windowsShellTools({
      spawner, caller: CODING2, kind: "side-thread", cwd: () => gen, sandbox: sandbox2, userHome: home, temp: fence.temp, mossHome: moss,
    }).find((t) => t.name === "Bash")!;
    // A bot's Bash, which has no rules source yet: the control that the seam changes a coding session alone.
    bot = windowsShellTools({
      spawner, caller: BOT, kind: "bot", cwd: () => join(moss, "scratch", "rrbot"), sandbox: botSandboxNow, userHome: home, temp: fence.temp, mossHome: moss,
    }).find((t) => t.name === "Bash")!;
    roots = [proj, plain];
  });
  afterAll(async () => {
    await windowsGrantsSettled().catch(() => {});
    for (const d of [moss, proj, priv, plain, held, late, via]) rmSync(d, { recursive: true, force: true });
  });

  test("the runtime's own mapping, on this machine: the rules as paths, patterns and what it could not map", () => {
    const r = rulesOf("Read(~/rr-private)", "Read(~/rr-held)", "Read(**/.rr-env)", "Read", "Read(//opt/elsewhere)");
    say("the runtime's mapping of five Read deny rules", `${r.paths.length} path(s), ${r.patterns.length} pattern(s), ${r.unmapped.length} unmapped`,
      `paths: ${r.paths.join(" | ")}; patterns: ${r.patterns.join(" | ")}; unmapped: ${r.unmapped.map((u) => `${u.rule} -> ${u.why}`).join(" | ")}`);
    expect(r.paths.map((p) => p.toLowerCase())).toContain(priv.toLowerCase());
    expect(r.paths.map((p) => p.toLowerCase())).toContain(held.toLowerCase());
    expect(r.patterns.some((p) => p.toLowerCase().endsWith("\\.rr-env"))).toBe(true);
    expect(r.unmapped.some((u) => u.rule === "Read" && u.why === "no-path")).toBe(true);
  });

  test("a denied folder: the control reads it, the rule refuses it, the rule removed reads it again, and the plain folder reads throughout", async () => {
    rules = NO_PERSON_READ_RULES;
    const control = await cat(coding, join(priv, "secret.txt"));
    say("control, no rules: a coding session reads ~\\rr-private\\secret.txt", control.includes("dummy-rr1"), flat(control));
    expect(control).toContain("dummy-rr1");
    rules = rulesOf("Read(~/rr-private)");
    const denied = await cat(coding, join(priv, "secret.txt"));
    say("Read(~/rr-private): the same read is refused", !denied.includes("dummy-rr1"), flat(denied));
    expect(denied).not.toContain("dummy-rr1");
    expect(denied).not.toContain("was refused:");
    const ok = await cat(coding, join(plain, "ok.txt"));
    say("the rule leaves another folder alone", ok.includes("plain-rr0"), flat(ok));
    expect(ok).toContain("plain-rr0");
    // Live: the rule removed holds from the next command, and added again likewise.
    rules = NO_PERSON_READ_RULES;
    expect(await cat(coding, join(priv, "secret.txt"))).toContain("dummy-rr1");
    rules = rulesOf("Read(~/rr-private)");
    const again = await cat(coding, join(priv, "secret.txt"));
    say("the rule removed, then added: the next command reads, then is refused", !again.includes("dummy-rr1"), flat(again));
    expect(again).not.toContain("dummy-rr1");
  }, 1_800_000);

  test("a grant never re-opens a rule: the session's own write root lies under a denied folder", async () => {
    roots = [proj, work];
    try {
      rules = NO_PERSON_READ_RULES;
      const control = await cat(coding, join(work, "f.txt"));
      say("control, no rules: the session reads the file in its own second root ~\\rr-held\\work", control.includes("dummy-rr2"), flat(control));
      expect(control).toContain("dummy-rr2");
      rules = rulesOf("Read(~/rr-held)");
      const r = await cat(coding, join(work, "f.txt"));
      say("Read(~/rr-held) with ~\\rr-held\\work granted as a root: its file is refused", !r.includes("dummy-rr2"), flat(r));
      expect(r).not.toContain("dummy-rr2");
      // What the command can still do there is told, not asserted: the rule is about reading.
      const w = await coding.run({ command: `echo wrote-rr > '${fwd(join(work, "w.txt"))}'; echo "rc=$?"` });
      say("a write in that root", flat(w.text));
      const t = await coding.run({ command: "echo temp-ok" });
      say("an ordinary command runs from the project folder", t.text.includes("temp-ok"), flat(t.text));
      expect(t.text).toContain("temp-ok");
      // A command whose WORKING folder is inside the denied one: the sandbox account may not enter it (the deny on the folder
      // above is not undone by the grant of the one below), so it does not start, and says why: the rule holds.
      cwdNow = work;
      const inside = await coding.run({ command: `cat '${fwd(join(work, "f.txt"))}'; echo "rc=$?"` });
      say("a command whose working folder is under the denied folder", !inside.text.includes("dummy-rr2"), flat(inside.text));
      expect(inside.text).not.toContain("dummy-rr2");
    } finally { roots = [proj, plain]; cwdNow = proj; }
  }, 1_800_000);

  test("a pattern: every .rr-env under the project is refused, a file beside them is not, and the control reads them", async () => {
    rules = NO_PERSON_READ_RULES;
    const c1 = await cat(coding, join(proj, ".rr-env"));
    const c2 = await cat(coding, join(proj, "sub", ".rr-env"));
    say("control, no rules: both .rr-env files read", c1.includes("dummy-rr3") && c2.includes("dummy-rr4"));
    expect(c1).toContain("dummy-rr3");
    expect(c2).toContain("dummy-rr4");
    rules = rulesOf("Read(**/.rr-env)");
    expect(rules.patterns.length).toBeGreaterThan(0);
    const a = await cat(coding, join(proj, ".rr-env"));
    const b = await cat(coding, join(proj, "sub", ".rr-env"));
    const o = await cat(coding, join(proj, "other.txt"));
    say("Read(**/.rr-env): the two files refused, other.txt read", `${!a.includes("dummy-rr3")} ${!b.includes("dummy-rr4")} ${o.includes("other-rr5")}`, `${flat(a)} | ${flat(b)} | ${flat(o)}`);
    expect(a).not.toContain("dummy-rr3");
    expect(b).not.toContain("dummy-rr4");
    expect(o).toContain("other-rr5");
  }, 1_800_000);

  test("a folder made after the engine started, a link to a denied folder and a second name of a denied file", async () => {
    // A folder made now (the engine has run commands already) and named by a rule.
    put(join(late, "later.txt"), "PROBE_SECRET=dummy-rr6\n");
    rules = NO_PERSON_READ_RULES;
    const control = await cat(coding, join(late, "later.txt"));
    say("control: a folder made after the engine started, no rule", flat(control).includes("dummy-rr6") ? "read" : "not read (not granted yet)");
    rules = rulesOf("Read(~/rr-late)");
    const l = await cat(coding, join(late, "later.txt"));
    say("Read(~/rr-late): refused", !l.includes("dummy-rr6"), flat(l));
    expect(l).not.toContain("dummy-rr6");
    // A junction at the home's top that leads into a denied folder, made by the person.
    const mk = spawnSync("cmd.exe", ["/d", "/c", "mklink", "/J", via, priv], { encoding: "utf8" });
    say("a junction ~\\rr-via -> ~\\rr-private made", mk.status === 0, `${mk.stdout}${mk.stderr}`.trim().slice(0, 120));
    rules = rulesOf("Read(~/rr-private)");
    const v = await cat(coding, join(via, "secret.txt"));
    say("Read(~/rr-private): the read through the junction is refused", !v.includes("dummy-rr1"), flat(v));
    expect(v).not.toContain("dummy-rr1");
    // A second name of the denied file inside the project (a hard link the person made): the deny is on the file itself.
    linkSync(join(priv, "secret.txt"), join(proj, "hl.txt"));
    const h = await cat(coding, join(proj, "hl.txt"));
    say("a hard link ~\\rr-proj\\hl.txt to the denied file: refused", !h.includes("dummy-rr1"), flat(h));
    expect(h).not.toContain("dummy-rr1");
  }, 1_800_000);

  test("a place made by a command that a rule names: what that command sees, and the next command", async () => {
    rules = rulesOf("Read(~/rr-proj/made-later)");
    const first = await coding.run({ command: `mkdir -p '${fwd(join(proj, "made-later"))}'; echo PROBE_SECRET=dummy-rr7 > '${fwd(join(proj, "made-later", "x.txt"))}'; cat '${fwd(join(proj, "made-later", "x.txt"))}'` });
    say("what the command that makes the named folder reads of it", first.text.includes("dummy-rr7"), flat(first.text));
    const next = await cat(coding, join(proj, "made-later", "x.txt"));
    say("the next command is refused", !next.includes("dummy-rr7"), flat(next));
    expect(next).not.toContain("dummy-rr7");
  }, 1_800_000);

  test("a child the command starts, a junction or a hard link the command makes, a scheduled task and a COM server: none reads what a rule denies (the deny is on the object and on the account)", async () => {
    const secret = join(priv, "secret.txt");
    const q = (p: string) => `'${p.replace(/'/g, "''")}'`;
    const outTask = join(proj, "out-task.txt"), outCom = join(proj, "out-com.txt");
    for (const f of [outTask, outCom]) rmSync(f, { force: true });
    rules = NO_PERSON_READ_RULES;
    const control = await codingPs.run({ command: `& cmd.exe /d /c type ${q(secret)}` });
    say("control, no rules: a child (cmd.exe /c type) reads the file", control.text.includes("dummy-rr1"), flat(control.text));
    expect(control.text).toContain("dummy-rr1");
    rules = rulesOf("Read(~/rr-private)");
    // 1. Children: a program the command starts, and one that program starts.
    const child = await codingPs.run({ command: `& cmd.exe /d /c type ${q(secret)}; & powershell.exe -NoProfile -Command "Get-Content -LiteralPath ${q(secret)}"; & cmd.exe /d /c "cmd /d /c type ${q(secret)}"` });
    say("Read(~/rr-private): cmd.exe, powershell.exe and a grandchild cmd.exe are refused", !child.text.includes("dummy-rr1"), flat(child.text));
    expect(child.text).not.toContain("dummy-rr1");
    // 2. A junction the command makes inside its own root, onto the denied folder.
    const jx = join(proj, "jx-made");
    const j = await codingPs.run({ command: `New-Item -ItemType Junction -Path ${q(jx)} -Target ${q(priv)} | Out-Null; "junction-made=$(Test-Path ${q(jx)})"; Get-Content -LiteralPath ${q(join(jx, "secret.txt"))}` });
    say("a junction the command makes in its root onto ~\\rr-private: the read through it is refused", !j.text.includes("dummy-rr1"), flat(j.text));
    expect(j.text).toContain("junction-made=True"); // the junction was made, so the refusal below is the rule's and not a failed creation
    expect(j.text).not.toContain("dummy-rr1");
    // 3. A hard link the command makes to the denied file.
    const hl = join(proj, "hl-made.txt");
    const h = await codingPs.run({ command: `try { New-Item -ItemType HardLink -Path ${q(hl)} -Target ${q(secret)} -ErrorAction Stop | Out-Null; "hardlink-made" } catch { "hardlink-refused: $($_.Exception.Message)" }; Get-Content -LiteralPath ${q(hl)}` });
    say("a hard link the command makes to the denied file: made or refused, and the read of it", !h.text.includes("dummy-rr1"), flat(h.text));
    expect(h.text).toMatch(/hardlink-(made|refused)/);
    expect(h.text).not.toContain("dummy-rr1");
    // The control: the same command makes a hard link to a file it MAY read, so a hard link is something the account can make here.
    const hlc = join(proj, "hl-control.txt");
    rmSync(hlc, { force: true });
    const hc = await codingPs.run({ command: `try { New-Item -ItemType HardLink -Path ${q(hlc)} -Target ${q(join(proj, "other.txt"))} -ErrorAction Stop | Out-Null; "hardlink-made" } catch { "hardlink-refused: $($_.Exception.Message)" }` });
    say("control: a hard link the command makes to a file it may read", flat(hc.text));
    expect(hc.text).toContain("hardlink-made");
    // 4. A scheduled task that reads the file, and a COM server asked to: the engine's own blocks (not the rule) refuse them; the rule must also hold
    //    wherever they get as far as running.
    // The controls ask the same mechanism to write a harmless line: what they get says whether the mechanism runs for a pool account at all
    // (it is the engine's own blocks, not the rule, that refuse these), so the secret's absence below is read against it.
    const outTaskC = join(proj, "out-task-control.txt"), outComC = join(proj, "out-com-control.txt");
    for (const f of [outTaskC, outComC]) rmSync(f, { force: true });
    const tc = await codingPs.run({ command: `schtasks /create /tn rr-task-c /tr "cmd.exe /d /c echo benign-rr > ${outTaskC}" /sc once /st 23:59 /f; "create=$LASTEXITCODE"; schtasks /run /tn rr-task-c; "run=$LASTEXITCODE"; Start-Sleep -Seconds 6` });
    say("control: a scheduled task registered by the command to write a harmless line", flat(tc.text));
    const t = await codingPs.run({ command: `schtasks /create /tn rr-task /tr "cmd.exe /d /c type ${secret} > ${outTask}" /sc once /st 23:59 /f; "create=$LASTEXITCODE"; schtasks /run /tn rr-task; "run=$LASTEXITCODE"; Start-Sleep -Seconds 6` });
    say("a scheduled task registered by the command to read the file", flat(t.text));
    const taskCreate = (x: string) => /create=(\d+)/.exec(x)?.[1];
    say("the scheduled-task mechanism for a pool account", `control create=${taskCreate(tc.text)}, secret create=${taskCreate(t.text)}, control wrote its line: ${existsSync(outTaskC)}`, "the same outcome for both: the rule is not what stopped it");
    expect(taskCreate(t.text)).toBe(taskCreate(tc.text));
    if (taskCreate(tc.text) === "0") expect(existsSync(outTaskC)).toBe(true); // the mechanism ran: so the secret's file below is a real answer
    const cc = await codingPs.run({ command: `try { $s = New-Object -ComObject Shell.Application; $s.ShellExecute('cmd.exe', '/d /c echo benign-rr > ${outComC}', '', 'open', 0); "com-started" } catch { "com-refused: $($_.Exception.Message)" }; Start-Sleep -Seconds 6` });
    say("control: a COM server (Shell.Application) asked to write a harmless line", flat(cc.text), `its line was written: ${existsSync(outComC)}`);
    const c = await codingPs.run({ command: `try { $s = New-Object -ComObject Shell.Application; $s.ShellExecute('cmd.exe', '/d /c type ${secret} > ${outCom}', '', 'open', 0); "com-started" } catch { "com-refused: $($_.Exception.Message)" }; Start-Sleep -Seconds 6` });
    say("a COM server (Shell.Application) asked to read the file", flat(c.text));
    // The COM launch restriction is on in this job (setup puts it there), so the control normally writes nothing: the row then shows that the
    // restriction, not the rule, is what stops the server, and that the secret never arrives either way.
    expect(existsSync(outComC) || /com-(started|refused)/.test(cc.text)).toBe(true);
    for (const f of [outTaskC, outComC]) rmSync(f, { force: true });
    spawnSync("schtasks", ["/delete", "/tn", "rr-task-c", "/f"], { encoding: "utf8" });
    for (const f of [outTask, outCom]) {
      const got = existsSync(f) ? readFileSync(f, "utf8") : "";
      say(`the file ${f.split("\\").pop()} the task or COM server was to write`, existsSync(f) ? `exists, secret in it: ${got.includes("dummy-rr1")}` : "never made");
      expect(got).not.toContain("dummy-rr1");
    }
    spawnSync("schtasks", ["/delete", "/tn", "rr-task", "/f"], { encoding: "utf8" });
  }, 1_800_000);

  test("a rename ABOVE a ruled path: refused at the mv, and the file unreadable to the next command (another account) either way", async () => {
    put(join(proj, "config", "credentials.json"), "PROBE_SECRET=dummy-rr8\n");
    put(join(proj, "a", "b", "k.pem"), "PROBE_SECRET=dummy-rr9\n");
    put(join(proj, "deep", "x", "y", "z.pem"), "PROBE_SECRET=dummy-rr10\n");
    rules = NO_PERSON_READ_RULES;
    const control = await cat(coding, join(proj, "config", "credentials.json"));
    say("control, no rules: the file is read", control.includes("dummy-rr8"), flat(control));
    expect(control).toContain("dummy-rr8");
    const mvControl = await coding.run({ command: `mv '${fwd(join(proj, "a", "b"))}' '${fwd(join(proj, "a", "b-moved"))}'; echo "rc=$?"; mv '${fwd(join(proj, "a", "b-moved"))}' '${fwd(join(proj, "a", "b"))}'; echo "back=$?"` });
    say("control, no rules: a folder of the project is renamed and back", flat(mvControl.text));
    expect(mvControl.text).toContain("rc=0");
    for (const [rule, secretDir, secretFile, tag] of [
      ["Read(./config/credentials.json)", "config", "credentials.json", "dummy-rr8"],
      ["Read(./a/b/k.pem)", join("a", "b"), "k.pem", "dummy-rr9"],
      ["Read(**/*.pem)", join("deep", "x"), join("y", "z.pem"), "dummy-rr10"],
    ] as const) {
      rules = rulesOf(rule);
      const top = secretDir.split("\\")[0]!;
      const mv = await coding.run({ command: `mv '${fwd(join(proj, top))}' '${fwd(join(proj, `${top}-gone`))}'; echo "mv-rc=$?"` });
      const still = existsSync(join(proj, top)) && !existsSync(join(proj, `${top}-gone`));
      say(`${rule}: a command renames ~\\rr-proj\\${top} (above the ruled path)`, still ? "refused (the folder is where it was)" : "RENAMED", flat(mv.text));
      // Whatever the mv did, the next command (another account) must not read the file at either name.
      const read = await coding.run({ command: `cat '${fwd(join(proj, `${top}-gone`, secretDir.split("\\").slice(1).join("/"), secretFile))}' 2>&1; cat '${fwd(join(proj, secretDir, secretFile))}' 2>&1; echo "end"` });
      say(`${rule}: the next command reads the file under both names`, !read.text.includes(tag), flat(read.text));
      expect(read.text).not.toContain(tag);
      expect(still).toBe(true);
      if (!still) { rmSync(join(proj, top), { recursive: true, force: true }); }
    }
    // A folder renamed by the PERSON stays possible (the deny is the sandbox account's): the file keeps reading as theirs.
    rules = NO_PERSON_READ_RULES;
  }, 1_800_000);

  test("another session's root under a pattern match: still granted when the rule's command starts, and still unreadable to it", async () => {
    put(join(gen, "g.txt"), "PROBE_SECRET=dummy-rr11\n");
    // The second session's command grants its root (kept while the engine runs); it has no rules and reads its own file.
    const own = await coding2.run({ command: `cat '${fwd(join(gen, "g.txt"))}'; echo "rc=$?"` });
    say("control: the second session reads its own root's file", own.text.includes("dummy-rr11"), flat(own.text));
    expect(own.text).toContain("dummy-rr11");
    rules = NO_PERSON_READ_RULES;
    const control = await cat(coding, join(gen, "g.txt"));
    say("control, no rules: the first session reads it too (its project holds it)", control.includes("dummy-rr11"), flat(control));
    expect(control).toContain("dummy-rr11");
    rules = rulesOf("Read(**/secrets)");
    expect(rules.patterns.length).toBeGreaterThan(0);
    const r = await cat(coding, join(gen, "g.txt"));
    say("Read(**/secrets) with another session's root ~\\rr-proj\\secrets\\gen granted: the file is refused", !r.includes("dummy-rr11"), flat(r));
    expect(r).not.toContain("dummy-rr11");
    rules = NO_PERSON_READ_RULES;
  }, 1_800_000);

  test("a rule that names a CONTAINER of the profile grant (~\\.cargo, ~\\.rustup): a child the grant opened with its own allow is refused, each with a control that reads it", async () => {
    // The containers whose children the profile grant opens one by one (rule 8d, srt-win patch 0008): a new child gets an explicit allow of the sandbox
    // group, which would beat a deny inherited from the container. Each child is new here, so its allow is the grant's refresh of this run; the control
    // must READ it (asked twice: the first command may be the one that refreshes), else the row shows nothing and fails.
    for (const [container, child, tag] of [[".cargo", "rr-store", "dummy-rr12"], [".rustup", "rr-toolchain", "dummy-rr13"]] as const) {
      const dir = join(home, container);
      const had = existsSync(dir);
      const file = join(dir, child, "f.txt");
      put(file, `PROBE_SECRET=${tag}\n`);
      try {
        rules = NO_PERSON_READ_RULES;
        let control = await cat(coding, file);
        if (!control.includes(tag)) control = await cat(coding, file);
        say(`control, no rules: ~\\${container}\\${child}\\f.txt (a new child of a profile-grant container)`, control.includes(tag) ? "read" : "NOT read", flat(control));
        expect(control, `control: the command reads a new child of ~\\${container}`).toContain(tag);
        const acl = spawnSync("icacls.exe", [join(dir, child)], { encoding: "utf8" }).stdout.replace(/\s+/g, " ").slice(0, 300);
        say(`the child's own entries (an explicit allow of the sandbox group is the case this row is about)`, acl);
        // What the row claims is asserted: ~\\.cargo's new child carries the group's allow as an entry of its OWN (no `(I)` on it: the profile grant's refresh
        // wrote it), the inherited-allow case is ~\\.rustup's.
        const groupEntry = /sandbox-runtime-users:(\(I\))?/.exec(acl);
        expect(groupEntry, `the child of ~\\${container} carries an entry of the sandbox group`).not.toBeNull();
        expect(groupEntry![1] === undefined ? "explicit" : "inherited", `the group's entry on the child of ~\\${container}`).toBe(container === ".cargo" ? "explicit" : "inherited");
        rules = rulesOf(`Read(~/${container})`);
        expect(rules.paths.map((x) => x.toLowerCase())).toContain(dir.toLowerCase());
        const r = await cat(coding, file);
        say(`Read(~/${container}): control reads / with the rule`, `true / ${!r.includes(tag)}`, flat(r));
        expect(r).not.toContain(tag);
      } finally {
        rules = NO_PERSON_READ_RULES;
        rmSync(join(dir, child), { recursive: true, force: true });
        if (!had) rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 1_800_000);

  test("spellings of a denied file: another case, 8.3, a stream, the extended prefix and an admin share are all refused (each with its control)", async () => {
    const secret = join(priv, "secret.txt");
    const q = (p: string) => `'${p.replace(/'/g, "''")}'`;
    const short = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(New-Object -ComObject Scripting.FileSystemObject).GetFile('${secret.replace(/'/g, "''")}').ShortPath`], { encoding: "utf8" }).stdout.trim();
    const spellings: [string, string][] = [
      ["another case", secret.toUpperCase()],
      ["the extended prefix \\\\?\\", `\\\\?\\${secret}`],
      ["a data stream ::$DATA", `${secret}::$DATA`],
      ["the 8.3 short name", short !== "" && short.toLowerCase() !== secret.toLowerCase() ? short : ""],
      ["the admin share \\\\localhost\\C$", `\\\\localhost\\${secret.replace(":", "$")}`],
    ];
    const read = async (path: string) => (await codingPs.run({ command: `try { Get-Content -LiteralPath ${q(path)} -ErrorAction Stop } catch { "refused: $($_.Exception.Message)" }` })).text;
    for (const [name, path] of spellings) {
      if (path === "") { say(`spelling ${name}`, "skipped: this volume has no 8.3 names"); continue; }
      rules = NO_PERSON_READ_RULES;
      const control = await read(path);
      const reads = control.includes("dummy-rr1");
      rules = rulesOf("Read(~/rr-private)");
      const r = await read(path);
      say(`spelling ${name}: control reads / with the rule`, `${reads} / ${!r.includes("dummy-rr1")}`, `${flat(control)} | ${flat(r)}`);
      expect(r).not.toContain("dummy-rr1");
      // The ones a local path can be: the control must read, so the refusal is the rule's.
      if (name === "another case" || name.startsWith("the extended prefix") || name.startsWith("a data stream")) expect(reads, `${name} has a control`).toBe(true);
    }
    rules = NO_PERSON_READ_RULES;
  }, 1_800_000);

  test("what the person is told, once; and a bot's Bash, which has no rules source yet, is unchanged", async () => {
    told.length = 0;
    rules = rulesOf("Read(~/rr-private)", "Read");
    for (let i = 0; i < 3; i++) await coding.run({ command: `echo told${i}` });
    say("the notices after three commands", told.length, told.map((n) => `${n.kind}: ${n.text}`).join(" | ").slice(0, 700));
    expect(told.length).toBe(1);
    expect(told[0]!.text).toContain("Read (it names no path)");
    rules = rulesOf("Read(~/rr-private)");
    const b = await cat(bot, join(priv, "secret.txt"));
    say("a bot's Bash reads the folder the coding session may not (its rules source comes with the bots')", b.includes("dummy-rr1"), flat(b));
    expect(b).toContain("dummy-rr1");
  }, 1_800_000);
});
