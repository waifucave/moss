// What runs a bot's command the person allowed (lane M16, bots/approved-run.ts): the fenced process as the bot's own
// session, in the recorded folder, with an environment built whole; output cut to the Bash tool's size with the whole of it
// copied into the bot's scratch folder; a fence held to the bot's own reach. A fake spawner records what it was given.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SandboxPolicy } from "../../contracts/fence";
import type { FencedRun, FencedRunResult, FencedSpawner } from "../../fence/spawn";
import { APPROVED_RUN_MAX_MS, OUTPUT_MAX, approvedRunFence, approvedRunner, reachFence, reachPolicy, type ApprovedRunJob } from "../approved-run";
import { MossFence } from "../../fence/fence";
import { botSandboxSettings } from "../../fence/sandbox-settings";
import { botPaths } from "../paths";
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
    expect(soFar.output).toContain("(the middle is left out here)");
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

describe("the fence the daemon draws an allowed command's run from", () => {
  test("at ask-risky its write roots are the bot's own reach, never the home; the person's read rules and the reach's denies are applied", () => {
    const user = realpathSync(tempDir());
    const moss = join(user, ".moss");
    mkdirSync(moss, { recursive: true });
    const fence = new MossFence({ os: "macos", home: user, mossHome: moss, temp: tempDir() });
    const caller = { kind: "session", sessionId: "b_alpha", sessionKind: "bot", bot: "alpha" } as const;
    const paths = botPaths(moss, "alpha");
    // The reach the bot's own Bash is drawn with (the daemon's `sandboxOf`, before its floors).
    const reach = botSandboxSettings(fence.forCaller(caller as never).policy(), { mossHome: moss, userHome: user, level: "ask-risky", ownFolders: [paths.scratch, paths.root], os: "macos", pathFolders: [] });
    const secret = join(user, "private-notes");
    const reads = () => ({ held: [], denyRead: [secret], literal: [secret], patterns: [], unmapped: [] }) as never;
    const policy = approvedRunFence(fence, reach, reads, "macos").policy(fence.contextFor?.(caller as never));
    expect(policy.allowWrite).toEqual([...(reach.filesystem?.allowWrite ?? [])]);
    expect(policy.allowWrite).not.toContain(user);
    // Its own scratch folder stays its own (the caller's places, which the sandbox adds for the bot's session).
    expect(policy.allowWrite.some((w) => w === user || user.startsWith(`${w}/`))).toBe(false);
    expect(policy.denyRead).toContain(secret);
    for (const d of reach.filesystem?.denyRead ?? []) expect(policy.denyRead).toContain(d);
    // The plain fence the node's own runner uses writes the whole home: wider than the bot's reach.
    expect(fence.policy(fence.contextFor?.(caller as never)).allowWrite).toContain(user);
  });
});
