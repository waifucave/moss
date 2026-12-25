import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HookRunner, readCapped, STDERR_CAP, STDOUT_CAP, type HookEventPayload, type HookSpec } from "../../src/plugins/hook-runner";
import { fenceFolders, pluginFenceAvailable } from "../../src/registry/plugin-fence";
import { ensurePluginRunFiles, type PluginRunGuard } from "../../src/registry/plugin-run";

function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "moss-hook-runner-"));
}

function mkPayload(overrides: Partial<HookEventPayload> = {}): HookEventPayload {
  return { event: "pre-tool", sessionId: "sess-1", pluginId: "demo", ts: 1234, ...overrides };
}

function mkSpec(overrides: Partial<HookSpec> = {}): HookSpec {
  return { pluginId: "demo", command: "true", cwd: tmpDir(), ...overrides };
}

/** A runner over its own temp MOSS home, and where a hook of `demo` may write there: its own temp folder under the
 *  fence (its TMPDIR; it writes nowhere else, #345's review), else `dir`. */
function runnerWritingTo(dir: string): { runner: HookRunner; writable: string } {
  const home = mkdtempSync(join(tmpdir(), "moss-hook-home-"));
  const guard: PluginRunGuard = { files: ensurePluginRunFiles(join(home, "run"), { mossHome: home }) };
  return { runner: new HookRunner(guard), writable: pluginFenceAvailable() ? fenceFolders(home, "demo", "hook-demo").tmp : dir };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Time enough for the hook to have begun: what is checked is that a running one is ended. (On a Mac a hook's first line can come after more than 100 ms.) */
const STARTED_MS = 1_000;

describe("HookRunner.run", () => {
  test("(a) exit-0 script echoing stdout → ok, stdout captured", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "echo hello-stdout" }), mkPayload());
    expect(result.status).toBe("ok");
    expect(result.stdout.trim()).toBe("hello-stdout");
    expect(result.reason).toBeUndefined();
  });

  test("(b) exit-2 script writing stderr → blocked, reason from stderr", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "echo denied-reason 1>&2; exit 2" }), mkPayload());
    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("denied-reason");
  });

  test("(b2) exit-2 with no stderr → blocked, reason undefined", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "exit 2" }), mkPayload());
    expect(result.status).toBe("blocked");
    expect(result.reason).toBeUndefined();
  });

  test("(c) exit-1 → error", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "echo boom 1>&2; exit 1" }), mkPayload());
    expect(result.status).toBe("error");
    expect(result.reason).toBe("boom");
  });

  test("(d) a sleeping script past its timeoutMs → timeout well before it ends, process is actually dead", async () => {
    const dir = tmpDir();
    const { runner, writable } = runnerWritingTo(dir);
    const pidFile = join(writable, "pid");
    const start = Date.now();
    const result = await runner.run(
      mkSpec({ cwd: dir, command: `echo $$ > "${pidFile}"; sleep 5`, timeoutMs: STARTED_MS }),
      mkPayload(),
    );
    const elapsed = Date.now() - start;

    expect(result.status).toBe("timeout");
    // Resolved well before the 5s sleep would have ended — proves the timer won the race. (Bounded at 4s, not near
    // the timeout: a loaded machine delays the timer and the spawn; only the sleep running out would mean a lost race.)
    expect(elapsed).toBeLessThan(4000);

    // Poll (bounded, short interval) that the spawned shell's own pid is no longer alive — proves
    // proc.kill() actually reaped the process rather than leaving it running in the background. Up to 4 s: the
    // condition is what is checked, the bound only keeps a failure from hanging.
    const pid = Number(readFileSync(pidFile, "utf8").trim());
    let alive = true;
    for (let i = 0; i < 200; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        alive = false;
        break;
      }
      await sleep(20);
    }
    expect(alive).toBe(false);
  });

  test("(e) stdout beyond the cap is truncated at 8192 chars", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "yes x | head -c 20000" }), mkPayload());
    expect(result.status).toBe("ok");
    expect(result.stdout.length).toBe(8192);
  });

  test("(f) the JSON payload arrives on stdin — round-trips through a `cat`", async () => {
    const runner = new HookRunner();
    const payload = mkPayload({ event: "session-start", extra: "field" });
    const result = await runner.run(mkSpec({ command: "cat" }), payload);
    expect(result.status).toBe("ok");
    expect(JSON.parse(result.stdout)).toEqual(payload);
  });

  test("(g) a bogus/nonexistent command → error, never throws", async () => {
    const runner = new HookRunner();
    const result = await runner.run(mkSpec({ command: "this-command-does-not-exist-xyz-123" }), mkPayload());
    expect(result.status).toBe("error");
  });

  test("(g2) Bun.spawn itself throwing (invalid cwd) → error, never throws", async () => {
    const runner = new HookRunner();
    const result = await runner.run(
      mkSpec({ command: "echo hi", cwd: "/no/such/directory/for/sure/xyz-abc-123" }),
      mkPayload(),
    );
    expect(result.status).toBe("error");
    expect(result.reason).toBeDefined();
  });

  test("(h) MOSS_SESSION_ID/MOSS_PLUGIN_ID/MOSS_HOOK_EVENT are set in the child's env", async () => {
    const runner = new HookRunner();
    const result = await runner.run(
      mkSpec({ pluginId: "plugin-x", command: 'printf "%s|%s|%s" "$MOSS_SESSION_ID" "$MOSS_PLUGIN_ID" "$MOSS_HOOK_EVENT"' }),
      mkPayload({ sessionId: "sess-42", pluginId: "plugin-x", event: "turn-end" }),
    );
    expect(result.status).toBe("ok");
    expect(result.stdout).toBe("sess-42|plugin-x|turn-end");
  });

  // C1 regression (4f T1 review): a child that exits before reading stdin (`exit 0`) combined with a
  // large payload can make Bun's FileSink stdin `write()`/`end()` REJECT (EPIPE) instead of throwing
  // synchronously. Pre-fix, that rejection was unhandled — Bun terminates the whole process on an
  // unhandled rejection ("UNHANDLED REJECTION: EPIPE: broken pipe, send"), which would take the
  // entire daemon down, not just this one hook run. Post-fix (awaiting the writes inside the
  // try/catch), the rejection is caught like any other early-exit write failure and run() just
  // resolves normally. The only meaningful assertion here is that this test (and the process running
  // it) SURVIVES at all — if the fix regresses, this whole test file crashes rather than reporting a
  // clean failure.
  test("(i) C1: large payload + child that exits before reading stdin → no unhandled EPIPE rejection, run() resolves ok", async () => {
    const runner = new HookRunner();
    const bigPayload = mkPayload({ padding: "x".repeat(5_000_000) }); // multi-MB, reliably triggers EPIPE on write
    const result = await runner.run(mkSpec({ command: "exit 0" }), bigPayload);
    expect(result.status).toBe("ok");
  });

  // C2 regression (4f T1 review): the timeout path used to call `proc.kill()` (default SIGTERM), which
  // a hook can trivially ignore (`trap '' TERM`). `await proc.exited` then blocks until the child exits
  // on its own — for a genuinely hung/infinite-loop hook, that's forever, defeating the timeout and
  // (downstream) hanging the pre-tool gate. Post-fix, the timeout path sends SIGKILL, which cannot be
  // trapped. The explicit 3000ms bun-test-level timeout (3rd arg) is a fail-fast guard for the RED
  // state: pre-fix this hook (SIGTERM-immune) makes run() hang for the sleep's full duration, and we
  // want that to show up as a fast, unambiguous test failure rather than stalling the whole suite.
  // NB: `sleep 2`, not `sleep 30` — `sh -c` forks `sleep` as a separate grandchild, so SIGKILLing the
  // `sh` process (proc.pid) orphans it rather than killing it; it self-exits on its own shortly after
  // (harmless), but `sleep 30` specifically collides with the literal `pgrep -f 'sleep 30'` orphan
  // check in test/agent/tools-bash.test.ts, so a longer-but-distinct duration avoids cross-file flakes.
  test(
    "(j) C2: SIGTERM-ignoring hook (trap '' TERM; sleep 10) past its timeoutMs → timeout resolves promptly via SIGKILL, child is dead",
    async () => {
      const dir = tmpDir();
      const { runner, writable } = runnerWritingTo(dir);
      const pidFile = join(writable, "pid");
      const start = Date.now();
      const result = await runner.run(
        mkSpec({ cwd: dir, command: `trap '' TERM; echo $$ > "${pidFile}"; sleep 10`, timeoutMs: STARTED_MS }),
        mkPayload(),
      );
      const elapsed = Date.now() - start;

      expect(result.status).toBe("timeout");
      // Well under the 10 s sleep: proves SIGKILL won, not the ignored SIGTERM + eventual natural exit. (The bound is
      // far from both, so a loaded machine's slower spawn and timer don't fail it.)
      expect(elapsed).toBeLessThan(5000);

      // Poll (bounded, short interval) that the spawned shell's own pid is no longer alive — proves
      // the timeout path actually killed the SIGTERM-immune process rather than merely giving up on it.
      const pid = Number(readFileSync(pidFile, "utf8").trim());
      let alive = true;
      for (let i = 0; i < 200; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
          break;
        }
        await sleep(20);
      }
      expect(alive).toBe(false);
    },
    12_000,
  );

  // C3 regression (4f T1 re-review, post-C1): the C1 fix awaited the stdin write/end BEFORE the
  // timeout `Promise.race` was constructed. A non-draining but ALIVE hook (never reads stdin)
  // combined with a payload above the pipe-buffer threshold (~512-600KB) blocks that awaited write
  // forever — the race/timer is never armed, so run() hangs unboundedly instead of resolving
  // "timeout". Fix: the stdin write/end is now a fire-and-forget task the race does not wait on, so
  // the timer is always armed immediately regardless of whether the write drains. `exec sleep 15`
  // (not `sleep 30`, to avoid the tools-bash.test.ts pgrep-sleep-30 collision) replaces the shell
  // with `sleep` via `exec` so it never reads stdin and the pipe never drains. The explicit 10 s
  // bun-test-level timeout (3rd arg) is a fail-fast guard for the RED state: pre-fix, this hangs
  // indefinitely (no timeout, ever) rather than reporting a clean failure.
  test(
    "(k) C3: non-draining alive hook + oversized (~1MB) payload + short timeout → resolves timeout promptly, write does not gate the race",
    async () => {
      const runner = new HookRunner();
      const bigPayload = mkPayload({ padding: "x".repeat(1_000_000) });
      const start = Date.now();
      const result = await runner.run(mkSpec({ command: "exec sleep 15", timeoutMs: 200 }), bigPayload);
      const elapsed = Date.now() - start;

      expect(result.status).toBe("timeout");
      // Budget well under the 15s sleep and well past the 200ms timeoutMs — proves the timer won
      // the race rather than the write blocking it indefinitely.
      expect(elapsed).toBeLessThan(5000);
    },
    10_000,
  );

  // C1(l) regression (4f whole-branch review): a hook that backgrounds a process which INHERITS
  // stdout (`sleep 10 & echo done`). `sh` writes "done" and EXITS — so proc.exited resolves ~instantly
  // and proc.exitCode is 0 (this is the NORMAL-exit path, NOT the timeout path) — but the backgrounded
  // grandchild keeps the pipe's write end open, so no EOF ever reaches our read. Pre-fix, the
  // normal-exit path did `new Response(proc.stdout).text()`, which reads to EOF and therefore BLOCKS
  // for the grandchild's whole lifetime (10s here); every engine hook site awaits run(), so the turn
  // wedges and never clears runningTurns — unrecoverable without a daemon restart. Post-fix, readCapped
  // races the read against a bounded deadline (the hook's own remaining budget, floored at 500ms) and
  // returns the partial "done" it already captured. `sleep 10`, not `sleep 30`: the latter collides with
  // tools-bash.test.ts's literal `pgrep -f 'sleep 30'` orphan guard. The 5 s bound sits well below the
  // grandchild's 10 s natural exit, which is what the pre-fix code waited for.
  test(
    "(l) C1: grandchild inheriting stdout holds the pipe open → readCapped returns partial promptly, never blocks to EOF",
    async () => {
      const runner = new HookRunner();
      const start = Date.now();
      const result = await runner.run(mkSpec({ command: "sleep 10 & echo done", timeoutMs: 300 }), mkPayload());
      const elapsed = Date.now() - start;

      expect(result.status).toBe("ok"); // sh exited 0 — classification is unchanged, uses proc.exitCode
      expect(result.stdout).toContain("done"); // partial-ok: we captured what was written before the deadline
      expect(elapsed).toBeLessThan(5000); // resolves at the ~500ms read deadline, nowhere near the 10s grandchild
    },
    12_000,
  );

  // C1(m) regression (4f whole-branch review): the UNBOUNDED-memory facet, exercised by a grandchild
  // that FLOODS the inherited stdout (`yes x & echo start`): sh exits instantly (proc.exited resolves,
  // exitCode 0) but the orphaned `yes` writes forever with no EOF. Pre-fix, `new Response(proc.stdout)
  // .text()` drains that unbounded stream into a single string — it never terminates, so run() BOTH
  // hangs AND grows RSS without bound (measured ~+1.1GB within 4s → daemon OOM). Post-fix, readCapped
  // reads at most STDOUT_CAP bytes then reader.cancel()s, which closes our read end so the orphan gets
  // SIGPIPE and dies, and resolves in ~ms with a capped string. NB a *bounded* huge dump (e.g. 64MB
  // `head -c … | tr`) does NOT reproduce this: Bun eagerly drains+buffers a finite producer's whole
  // stdout into memory BEFORE proc.exited resolves, so pre-fix and post-fix show the same peak there —
  // only an unbounded producer distinguishes them (see task-4-report.md). Asserts cap + prompt
  // resolution (2500ms bun-test timeout = RED guard; pre-fix hangs) + a bounded RSS delta around run().
  test(
    "(m) C1: grandchild flooding stdout → readCapped caps output and bounds memory, never buffers unboundedly",
    async () => {
      const runner = new HookRunner();
      const start = Date.now();
      const result = await runner.run(mkSpec({ command: "yes x & echo start" }), mkPayload());
      const elapsed = Date.now() - start;

      expect(result.status).toBe("ok");
      expect(result.stdout.length).toBe(STDOUT_CAP); // capped at the very constant `run` hands readCapped, not the unbounded flood
      expect(elapsed).toBeLessThan(5000); // resolves at the cap (in ms when idle), no hang: a hang never resolves
      // What this row is about (the bytes `readCapped` holds) is measured on `readCapped` itself in the rows below: the RSS of the shared test process is not a measure of it (it moved 185 MB to 1.1 GB with the same fixed code,
      // by when Bun gave back the pipe's own buffers), so it is no longer asserted here.
    },
    10_000,
  );

  // C1(m), the memory facet, measured on what `readCapped` holds: a stream that never ends, pulled only when read, counts every byte it was asked for. A reader that stopped at the cap pulled the cap (and cancelled the
  // stream); one that did not would pull without bound (with the cap removed this row's count is the whole 2 s deadline's worth: hundreds of megabytes, and the row fails).
  test("(m) C1: readCapped pulls at most the cap from a stream that never ends, then cancels it", async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode("x".repeat(1024));
    const flood = new ReadableStream<Uint8Array>({ pull(c) { pulled += chunk.length; c.enqueue(chunk); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const out = await readCapped(flood, STDOUT_CAP, 2_000);
    expect(out.length).toBe(STDOUT_CAP);
    expect(pulled).toBeLessThanOrEqual(STDOUT_CAP + chunk.length);
    await Bun.sleep(20);
    expect(cancelled).toBe(true);
    const after = pulled;
    await Bun.sleep(50);
    expect(pulled).toBe(after); // nothing reads on after the cancel
  });

  // The cap on stderr, through `run`: a hook that blocks (exit 2) with a grandchild flooding stderr gives a reason no longer than STDERR_CAP, so `run` hands readCapped that constant for stderr too.
  test("(m) C1: a hook's stderr is capped at STDERR_CAP through run()", async () => {
    const result = await new HookRunner().run(mkSpec({ command: "yes e >&2 & exit 2" }), mkPayload());
    expect(result.status).toBe("blocked");
    const n = result.reason?.length ?? 0;
    expect(n).toBeLessThanOrEqual(STDERR_CAP);
    expect(n).toBeGreaterThan(STDERR_CAP / 2);
  }, 10_000);

  test("(m) C1: readCapped gives up on a stream that says nothing at its deadline, with what it had", async () => {
    let sent = false;
    const stuck = new ReadableStream<Uint8Array>({ pull(c) { if (!sent) { sent = true; c.enqueue(new TextEncoder().encode("partial")); return; } return new Promise<void>(() => {}); } }, { highWaterMark: 0 });
    const start = Date.now();
    expect(await readCapped(stuck, 8192, 300)).toBe("partial");
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});
