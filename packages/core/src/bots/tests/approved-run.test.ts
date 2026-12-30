// What runs a bot's command the person allowed (lane M16, bots/approved-run.ts): the fenced process as the bot's own
// session, in the recorded folder, with an environment built whole; output cut to the Bash tool's size with the whole of it
// copied into the bot's scratch folder; a fence held to the bot's own reach. A fake spawner records what it was given.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxPolicy } from "../../contracts/fence";
import { openEnv } from "../../fence/open-env";
import type { FencedRun, FencedRunResult, FencedSpawner } from "../../fence/spawn";
import { APPROVED_RUN_MAX_MS, OUTPUT_MAX, approvedRunFence, approvedRunner, linuxPatternReads, reachFence, reachPolicy, type ApprovedRunJob } from "../approved-run";
import { removeTemps, tempDir } from "./fixtures";

afterEach(() => removeTemps());

function spawnerOf(answer: (run: FencedRun) => FencedRunResult | Promise<FencedRunResult>) {
  const runs: FencedRun[] = [];
  const spawner: FencedSpawner = { available: true, run: async (r) => { runs.push(r); return answer(r); } };
  return { spawner, runs };
}

function setup(answer: (run: FencedRun) => FencedRunResult | Promise<FencedRunResult>, os: "macos" | "windows" = "macos") {
  const home = tempDir();
  const user = tempDir();
  const s = spawnerOf(answer);
  const runner = approvedRunner({
    spawner: () => s.spawner, mossHome: home, userHome: user, os,
    caller: (job) => ({ kind: "session", sessionId: job.sessionId, sessionKind: "bot", bot: job.bot! }) as never,
    windows: () => ({ sandbox: { filesystem: { allowWrite: ["/w"] } } as never }),
  });
  const cwd = tempDir();
  const job = (over: Partial<ApprovedRunJob> = {}): ApprovedRunJob => ({
    sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab", callId: "call_1", tool: "Bash", command: "make", cwd, timeoutMs: APPROVED_RUN_MAX_MS, signal: new AbortController().signal, ...over,
  });
  return { home, user, runner, runs: s.runs, job, cwd };
}

const exited = (stdout: string, code = 0): FencedRunResult => ({ kind: "exited", code, stdout, stderr: "", shell: "sh" as never });

test("a command with no sandbox finds the person's signed-in tools and gets nothing else the engine was started with", () => {
  expect(openEnv({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C", MOSS_HOME: "/m", SOME_API_KEY: "dummy", LANG: "" }))
    .toEqual({ PATH: "/bin", USER: "k", SSH_AUTH_SOCK: "/a/agent", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/bus", LC_ALL: "C" });
});

describe("an allowed command's run", () => {
  test("runs as the bot's own session, in the recorded folder, with an environment built whole and the limit given", async () => {
    const w = setup(() => exited("hello\n"));
    const end = await w.runner.run(w.job());
    expect(end).toEqual({ kind: "exited", code: 0, output: "hello\n" });
    const r = w.runs[0]!;
    expect(r.command).toBe("make");
    expect(r.cwd).toBe(w.cwd);
    expect(r.timeoutMs).toBe(APPROVED_RUN_MAX_MS);
    expect(r.who.caller).toMatchObject({ kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" });
    expect(Object.keys(r.env).sort()).toEqual(["HOME", "LANG", "PATH", "TERM", "TMPDIR"]);
    expect(r.env.HOME).toBe(w.user);
    expect(r.env.TMPDIR).toBe(join(w.home, "scratch", "alpha"));
    // macOS and Linux: no Windows-only settings are passed.
    expect(r.shell).toBeUndefined();
    expect(r.sandbox).toBeUndefined();
  });

  test.skipIf(process.platform === "win32")("for a bot with no sandbox at its level it runs as the bot's own command would: its environment, any folder; the fenced process isn't asked", async () => {
    const home = tempDir(), user = tempDir(), elsewhere = tempDir(), s = spawnerOf(() => exited("fenced"));
    const runner = approvedRunner({
      spawner: () => s.spawner, open: (j) => j.sessionId === "b_alpha", mossHome: home, userHome: user, os: process.platform === "darwin" ? "macos" : "linux",
      caller: (j) => ({ kind: "session", sessionId: j.sessionId, sessionKind: "bot", bot: j.bot! }) as never,
    });
    const job = (sessionId: string): ApprovedRunJob => ({ sessionId, bot: "alpha", taskId: `apr_${sessionId}`, callId: "call_1", tool: "Bash", command: `echo made > '${elsewhere}/made'; echo "$HOME|$PATH"; exit 3`, cwd: tempDir(), timeoutMs: 60_000, signal: new AbortController().signal });
    expect(await runner.run(job("b_alpha"))).toEqual({ kind: "exited", code: 3, output: `${user}|${process.env.PATH}\n` });
    expect([readFileSync(join(elsewhere, "made"), "utf8"), s.runs.length]).toEqual(["made\n", 0]);
    expect(await runner.run(job("b_other"))).toMatchObject({ output: "fenced" });
  });

  test.skipIf(process.platform === "win32")("a plugin it moves into the plugins folder is its bot's, as after the bot's own Bash", async () => {
    const home = tempDir(), user = tempDir(), folder = join(home, "plugins"), drops: string[][] = [];
    mkdirSync(join(folder, "there-before"), { recursive: true });
    const runner = approvedRunner({
      spawner: () => { throw new Error("not asked"); }, open: () => true, mossHome: home, userHome: user, os: process.platform === "darwin" ? "macos" : "linux",
      caller: (j) => ({ kind: "session", sessionId: j.sessionId, sessionKind: "bot", bot: j.bot! }) as never, pluginDrops: { folder, dropped: (name, bot) => drops.push([name, bot]) },
    });
    await runner.run({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_drop", callId: "call_1", tool: "Bash", command: `mkdir '${folder}/greeter' '${folder}/.half'`, cwd: user, timeoutMs: 5_000, signal: new AbortController().signal });
    expect(drops).toEqual([["greeter", "alpha"]]);
  });

  test("on Windows the PowerShell tool runs in PowerShell with the bot's own sandbox settings", async () => {
    const w = setup(() => exited(""), "windows");
    await w.runner.run(w.job({ tool: "PowerShell" }));
    expect(w.runs[0]!.shell).toBe("powershell");
    expect(w.runs[0]!.sandbox).toEqual({ filesystem: { allowWrite: ["/w"] } } as never);
  });

  test("output streamed as it comes is what the bot reads; a timeout and a refusal say so", async () => {
    const streamed = setup((r) => { r.onOutput?.("a", "stdout"); r.onOutput?.("b", "stderr"); return exited("ignored"); });
    expect((await streamed.runner.run(streamed.job())).output).toBe("ab");
    const late = setup(() => ({ kind: "timeout", stdout: "x", stderr: "", shell: "sh" as never }));
    expect(await late.runner.run(late.job())).toEqual({ kind: "timeout", output: "x" });
    const refused = setup(() => ({ kind: "refused", reason: "no fence here" }));
    expect(await refused.runner.run(refused.job())).toEqual({ kind: "refused", reason: "no fence here", output: "" });
  });

  test("a long output is cut to the Bash tool's size, the line between included; all of it is copied into the bot's scratch folder", async () => {
    const big = `${"h".repeat(40_000)}${"t".repeat(40_000)}`;
    const w = setup((r) => { r.onOutput?.(big, "stdout"); return exited(""); });
    const end = await w.runner.run(w.job());
    expect(end.output.length).toBeLessThanOrEqual(OUTPUT_MAX);
    expect(end.output.length).toBeGreaterThan(OUTPUT_MAX - 100);
    expect(end.output.startsWith("h".repeat(14_900))).toBe(true);
    expect(end.output.endsWith("t".repeat(14_900))).toBe(true);
    expect(end.output).toContain(`(${80_000 - 2 * Math.floor((OUTPUT_MAX - 80) / 2)} characters left out here)`);
    expect(end.file).toBe(join(w.home, "scratch", "alpha", "moss-approved-apr_0123456789ab.log"));
    expect(readFileSync(end.file!, "utf8")).toBe(big);
  });

  test("the copy is made new: a file or a link already at its name is never written through", async () => {
    const big = "x".repeat(OUTPUT_MAX + 10);
    const w = setup((r) => { r.onOutput?.(big, "stdout"); return exited(""); });
    const scratch = join(w.home, "scratch", "alpha");
    mkdirSync(scratch, { recursive: true });
    const elsewhere = join(tempDir(), "target.txt");
    writeFileSync(elsewhere, "keep");
    symlinkSync(elsewhere, join(scratch, "moss-approved-apr_0123456789ab.log"));
    const end = await w.runner.run(w.job());
    expect(end.file).toBeUndefined();
    expect(readFileSync(elsewhere, "utf8")).toBe("keep");
  });

  test("what a run cut off by the engine's stop had printed is read back from the engine's own log", async () => {
    const w = setup((r) => { r.onOutput?.("half done\n", "stdout"); return exited(""); });
    await w.runner.run(w.job());
    expect(existsSync(join(w.home, "logs", "approved"))).toBe(true);
    expect(w.runner.soFar({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab" })).toEqual({ output: "half done\n" });
    expect(w.runner.soFar({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_ffffffffffff" })).toEqual({ output: "" });
  });

  test("what a long run cut off by the engine's stop had printed is cut to the Bash tool's size, the line between included", async () => {
    const w = setup((r) => { r.onOutput?.(`${"h".repeat(40_000)}${"t".repeat(40_000)}`, "stdout"); return exited(""); });
    await w.runner.run(w.job());
    const soFar = w.runner.soFar({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab" });
    expect(soFar.output.length).toBeLessThanOrEqual(OUTPUT_MAX);
    expect(soFar.output.startsWith("h".repeat(14_900))).toBe(true);
    expect(soFar.output.endsWith("t".repeat(14_900))).toBe(true);
    expect(soFar.output).toContain(`(${80_000 - 2 * Math.floor((OUTPUT_MAX - 80) / 2)} bytes left out here)`);
  });

  test("one task id runs once: a second run of the same id is refused (its log is made new)", async () => {
    const w = setup(() => exited("ok"));
    await w.runner.run(w.job());
    const again = await w.runner.run(w.job());
    expect(again.kind).toBe("refused");
    expect(w.runs).toHaveLength(1);
  });
});

describe("the fence an allowed command is drawn from is held to the bot's own reach", () => {
  const base = { allowWrite: ["/home", "/tmp"], denyWrite: ["/home/.moss/keys"], denyRead: ["/home/.ssh"] } as unknown as SandboxPolicy;
  test("its write roots are the reach's; the reach's denies are added; Linux keeps plain paths only", () => {
    const reach = { filesystem: { allowWrite: ["/home/.moss/scratch/alpha"], denyWrite: ["/home/.git/**"], denyRead: ["/home/.aws", "/home/**/*.pem"] } } as never;
    const mac = reachPolicy(base, reach, "macos");
    expect(mac.allowWrite).toEqual(["/home/.moss/scratch/alpha"]);
    expect(mac.denyWrite).toEqual(["/home/.moss/keys", "/home/.git/**"]);
    expect(mac.denyRead).toEqual(["/home/.ssh", "/home/.aws", "/home/**/*.pem"]);
    const linux = reachPolicy(base, reach, "linux");
    expect(linux.denyRead).toEqual(["/home/.ssh", "/home/.aws"]);
    expect(reachPolicy(base, undefined, "macos")).toBe(base);
  });
  test("the fence view answers every policy through the reach and passes the rest through", () => {
    const fence = { policy: () => base, home: "/home", other: function () { return this === fence; } };
    const view = reachFence(fence, { filesystem: { allowWrite: ["/only"] } } as never, "macos");
    expect(view.policy().allowWrite).toEqual(["/only"]);
    expect(view.home).toBe("/home");
    expect(view.other()).toBe(true);
  });
});

// The rows below never draw a fence or a reach through the code that names the account's default MOSS homes (it
// resolves the real home): the fence is a stand-in with this row's policy, the reach is written out from the row's own
// temp folders, and the Linux walk reads the disk through `fsWithin`, which answers nothing outside the row's folders.

/** A stand-in fence: `base` for every caller. */
const fenceOf = (base: SandboxPolicy) => ({ policy: () => base });
const policyOf = (o: Partial<SandboxPolicy>): SandboxPolicy => ({ allowWrite: [], denyWrite: [], denyRead: [], ...o }) as unknown as SandboxPolicy;
/** The person's read rules, as `personReadRules` gives them, for plain places and patterns. */
const rulesOf = (literal: string[], patterns: string[] = []) => ({ held: [], denyRead: [...literal, ...patterns], literal, patterns, unmapped: [], partial: [], userHome: "/", signature: "" }) as never;
/** The disk, as the walk reads it, for `roots` only: anything outside them is not there. */
function fsWithin(...roots: string[]) {
  const mine = (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`));
  const seen: string[] = [];
  const listed: string[] = [];
  return {
    seen, listed,
    kind: async (p: string) => { seen.push(p); if (!mine(p)) return null; try { const s = lstatSync(p); return s.isDirectory() ? "dir" as const : s.isFile() ? "file" as const : "other" as const; } catch { return null; } },
    list: async (d: string) => { seen.push(d); listed.push(d); return mine(d) ? readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })) : []; },
  };
}

describe("the fence the daemon draws an allowed command's run from", () => {
  test("its write roots are the bot's own reach, never the home; the person's read rules and the reach's denies are applied", async () => {
    const user = realpathSync(tempDir());
    const scratch = join(user, ".moss", "scratch", "alpha");
    const secret = join(user, "private-notes");
    // The node's own fence writes the whole home; the bot's reach at ask-risky, its own folders.
    const fence = fenceOf(policyOf({ allowWrite: [user], denyRead: [join(user, ".moss", "run")] }));
    const reach = { filesystem: { allowWrite: [scratch], denyWrite: [join(user, ".zshrc")], denyRead: [join(user, ".ssh")] } } as never;
    const { fence: held, note } = await approvedRunFence(fence, reach, () => rulesOf([secret]), "macos");
    const policy = held.policy();
    expect(policy.allowWrite).toEqual([scratch]);
    expect(policy.allowWrite).not.toContain(user);
    for (const d of [secret, join(user, ".ssh"), join(user, ".moss", "run")]) expect(policy.denyRead).toContain(d);
    expect(policy.denyWrite).toContain(join(user, ".zshrc"));
    expect(note).toBeUndefined();
  });
});

describe("on Linux, the read-deny patterns are held as the bot's own Bash holds them", () => {
  test("a person's pattern rule read-denies each place it names in the folders the run can write, found before it starts; other files stay readable", async () => {
    const user = realpathSync(tempDir());
    const scratch = join(user, ".moss", "scratch", "alpha");
    const project = join(user, "project");
    const elsewhere = realpathSync(tempDir());
    for (const d of [scratch, join(project, "sub")]) mkdirSync(d, { recursive: true });
    for (const f of [join(project, ".env"), join(project, "sub", ".env"), join(project, "ok.txt"), join(scratch, ".env"), join(elsewhere, ".env")]) writeFileSync(f, "dummy");
    const fence = fenceOf(policyOf({ allowWrite: [user] }));
    const reach = { filesystem: { allowWrite: [project, scratch], denyRead: [] } } as never;
    const rules = rulesOf([], ["/**/.env"]);
    const fs = fsWithin(user, elsewhere);
    const { fence: held, note } = await approvedRunFence(fence, reach, () => rules, "linux", { fs });
    const policy = held.policy();
    for (const f of [join(project, ".env"), join(project, "sub", ".env"), join(scratch, ".env")]) expect(policy.denyRead).toContain(f);
    expect(policy.denyRead).not.toContain(join(project, "ok.txt"));
    // Outside the folders it can write, as for the bot's own Bash: not held by the command's sandbox.
    expect(policy.denyRead).not.toContain(join(elsewhere, ".env"));
    // Held by the places it names: the pattern itself is not given to bubblewrap, which can't match it.
    expect(policy.denyRead).not.toContain("/**/.env");
    expect(note).toBeUndefined();
    // The walk looked only in the row's own folders.
    expect(fs.seen.every((p) => p === user || p.startsWith(`${user}/`))).toBe(true);
    // macOS's fence holds the pattern itself, and nothing is walked.
    const mac = fsWithin(user);
    expect((await approvedRunFence(fence, reach, () => rules, "macos", { fs: mac })).fence.policy().denyRead).toContain("/**/.env");
    expect(mac.seen).toEqual([]);
  });

  test("a pattern with a fixed folder of its own outside the write roots is looked for there, no deeper than it names", async () => {
    const user = realpathSync(tempDir());
    for (const d of [join(user, "keys", "a", "b"), join(user, "w")]) mkdirSync(d, { recursive: true });
    for (const f of [join(user, "keys", "a", "x.pem"), join(user, "keys", "a", "x.txt"), join(user, "keys", "a", "b", "y.pem")]) writeFileSync(f, "dummy");
    expect((await linuxPatternReads([join(user, "keys", "**", "*.pem")], [join(user, "w")], { fs: fsWithin(user) })).places.sort()).toEqual([join(user, "keys", "a", "b", "y.pem"), join(user, "keys", "a", "x.pem")]);
    const fs = fsWithin(user);
    expect((await linuxPatternReads([join(user, "keys", "*", "*.pem")], [join(user, "w")], { fs })).places).toEqual([join(user, "keys", "a", "x.pem")]);
    expect(fs.listed).toEqual([join(user, "keys"), join(user, "keys", "a")]);
  });

  test("a walk past its bound hides the folders it didn't reach, and the run's note says so in the bot's own Bash's words", async () => {
    const user = realpathSync(tempDir());
    const w = join(user, "w");
    for (const d of ["a/deep", "b/deep", "c"]) mkdirSync(join(w, d), { recursive: true });
    const short = await linuxPatternReads(["/**/.env"], [w], { fs: fsWithin(user), bound: { maxVisited: 3 } });
    expect(short.places.sort()).toEqual([join(w, "a"), join(w, "b"), join(w, "c")]);
    expect(short.hidden.sort()).toEqual(short.places.sort());
    const { note } = await approvedRunFence(fenceOf(policyOf({ allowWrite: [w] })), { filesystem: { allowWrite: [w] } } as never, () => rulesOf([], ["/**/.env"]), "linux", { fs: fsWithin(user), bound: { maxVisited: 3 } });
    expect(note).toStartWith("[sandbox] hidden from reads this run");
    for (const d of ["a", "b", "c"]) expect(note).toContain(join(w, d));
    // With room, nothing is hidden where no place matches.
    expect((await linuxPatternReads(["/**/.env"], [w], { fs: fsWithin(user) })).places).toEqual([]);
    // Past its cap of places found, their parents are hidden instead, never above the folder the walk started in.
    for (const d of ["a", "b", "c"]) writeFileSync(join(w, d, ".env"), "dummy");
    expect((await linuxPatternReads(["/**/.env"], [w], { fs: fsWithin(user) })).places.sort()).toEqual([join(w, "a", ".env"), join(w, "b", ".env"), join(w, "c", ".env")]);
    expect((await linuxPatternReads(["/**/.env"], [w], { fs: fsWithin(user), bound: { maxFound: 2 } })).places).toEqual([w]);
  });

  test("the walk doesn't hold the engine: other work runs while it reads, and a stop ends it with nothing started", async () => {
    const user = realpathSync(tempDir());
    const w = join(user, "w");
    for (let i = 0; i < 40; i++) mkdirSync(join(w, `d${i}`, "x"), { recursive: true });
    const base = fsWithin(user);
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 0);
    const slow = { kind: base.kind, list: async (d: string) => { await new Promise((r) => setTimeout(r, 1)); return base.list(d); } };
    try {
      expect((await linuxPatternReads(["/**/.env"], [w], { fs: slow })).places).toEqual([]);
    } finally { clearInterval(timer); }
    expect(ticks).toBeGreaterThan(0);
    const stop = new AbortController();
    const stopping = { kind: base.kind, list: async (d: string) => { stop.abort(); return base.list(d); } };
    expect(await linuxPatternReads(["/**/.env"], [w], { fs: stopping, signal: stop.signal })).toMatchObject({ places: [], stopped: true });
    // The runner starts nothing for a run stopped while its fence was being made.
    const s = spawnerOf(() => exited("ran"));
    const job = new AbortController();
    const runner = approvedRunner({
      spawner: async () => { job.abort(); return { spawner: s.spawner }; }, mossHome: tempDir(), userHome: user, os: "linux",
      caller: (j) => ({ kind: "session", sessionId: j.sessionId, sessionKind: "bot", bot: j.bot! }) as never,
    });
    const end = await runner.run({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab", callId: "call_1", tool: "Bash", command: "make", cwd: tempDir(), timeoutMs: APPROVED_RUN_MAX_MS, signal: job.signal });
    expect(end).toEqual({ kind: "refused", reason: "it was stopped before it started", output: "" });
    expect(s.runs).toHaveLength(0);
  });

  test("the line the fence adds is the run's note, after the sandbox's own", async () => {
    const s = spawnerOf(() => ({ ...exited("ok"), note: "the sandbox's own note" }));
    const user = realpathSync(tempDir());
    const runner = approvedRunner({
      spawner: async () => ({ spawner: s.spawner, note: "[sandbox] hidden from reads this run: /w/a" }), mossHome: tempDir(), userHome: user, os: "linux",
      caller: (j) => ({ kind: "session", sessionId: j.sessionId, sessionKind: "bot", bot: j.bot! }) as never,
    });
    const end = await runner.run({ sessionId: "b_alpha", bot: "alpha", taskId: "apr_0123456789ab", callId: "call_1", tool: "Bash", command: "make", cwd: tempDir(), timeoutMs: APPROVED_RUN_MAX_MS, signal: new AbortController().signal });
    expect(end.note).toBe("the sandbox's own note\n[sandbox] hidden from reads this run: /w/a");
  });
});
