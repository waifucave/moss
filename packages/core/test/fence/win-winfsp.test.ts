import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WINFSP_BLOCK, type WinfspEditDeps, makeWinfspCheck, winfspCheckArgs, winfspEditScript, winfspFailedPath, winfspGateNow, winfspLiveFolders, winfspProblem, winfspRegisterTaskArgs, winfspRemove, winfspRepairTaskName, winfspSetup, winfspStatePath, winfspTaskName } from "../../src/fence/win-winfsp";

const G = "S-1-5-21-1-2-3-1006";
const OWNER = "S-1-5-21-1-2-3-1001";
const SAFE = "check: service WinFsp: the sandbox accounts may not start or change it\ncheck: live folders: possible (this account may make a WinFsp volume)\ncheck: SAFE (the sandbox accounts can't make a WinFsp volume or load WinFsp's driver)";
const UNSAFE = "check: live folders: possible\ncheck: FAILS CLOSED: the sandbox accounts may start or change WinFsp's driver (WinFsp+2027)";
const LAUNCHER = "check: FAILS CLOSED: the sandbox accounts may have WinFsp's launcher start \"memfs64\", which runs as SYSTEM";
const decode = (argv: readonly string[]): string => Buffer.from(argv[argv.length - 1]!, "base64").toString("utf16le");

describe("winfspProblem (every sandboxed command, when WinFsp is on the environment)", () => {
  test("WinFsp absent: nothing checked, nothing refused", () => {
    expect(winfspProblem({ installed: false, check: null })).toBeNull();
  });
  test("effective: SAFE runs, whoever's value it is; anything else is one sentence with the cause and the fix", () => {
    expect(winfspProblem({ installed: true, check: { code: 0, out: SAFE } })).toBeNull();
    const p = winfspProblem({ installed: true, check: { code: 3, out: UNSAFE } })!;
    expect(p).toContain("WinFsp+2027");
    expect(p).toContain("sandbox setup` again");
    expect(p.split(". ").length).toBe(1);
    const l = winfspProblem({ installed: true, check: { code: 3, out: LAUNCHER } })!;
    expect(l).toContain("\"memfs64\"");
    expect(l).toContain("Developer feature");
    expect(winfspProblem({ installed: true, check: null })).toContain("reinstall MOSS");
    expect(winfspProblem({ installed: true, check: null, missing: "group" })).toContain("sandbox-runtime-users");
    expect(winfspProblem({ installed: true, check: { code: 0, out: "" } })).toContain("no verdict");
  });
  test("live folders are read from the check's own line", () => {
    expect(winfspLiveFolders(SAFE).possible).toBe(true);
    expect(winfspLiveFolders("check: live folders: not possible (this account may not make a WinFsp volume: NTSTATUS 0xc0000022)").possible).toBe(false);
  });
});

describe("winfspGateNow (the fence's and the mount's gate)", () => {
  test("off: never refuses, never checks", async () => {
    let called = 0;
    expect(await winfspGateNow(async () => { called++; return "x"; }, false)).toBeNull();
    expect(called).toBe(0);
  });
  test("on: the check's answer; no check or a throwing one refuses", async () => {
    expect(await winfspGateNow(async () => null, true)).toBeNull();
    expect(await winfspGateNow(async () => "refused", true)).toBe("refused");
    expect(await winfspGateNow(undefined, true)).toContain("can't be checked");
    expect(await winfspGateNow(async () => { throw new Error("boom"); }, true)).toContain("boom");
  });
  test("the block is off in this build", () => {
    expect(WINFSP_BLOCK).toBe(false);
  });
});

describe("makeWinfspCheck", () => {
  const REG_HAS = "HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Services\\WinFsp+20261203T010226Z\r\n\r\nEnd of search: 1 match(es) found.";
  const REG_NONE = "End of search: 0 match(es) found.";
  /** An exec answering the services' query with `reg` and the helper's check with `check()`. */
  const execOf = (reg: string, check: () => { code: number; stdout: string }, seen: string[][] = []) => async (a: readonly string[]) => {
    seen.push([...a]);
    return a[0]!.endsWith("reg.exe") ? { code: 0, stdout: reg } : check();
  };
  const base = { helper: "C:\\h.exe", groupSid: () => G, sleep: async () => {} };
  test("with the helper, the helper decides (it says SAFE at once where WinFsp isn't): the registry isn't asked", async () => {
    const seen: string[][] = [];
    const absent = "check: SAFE (WinFsp isn't on this computer: no driver service, no control device)";
    const check = makeWinfspCheck({ ...base, exec: execOf(REG_NONE, () => ({ code: 0, stdout: absent }), seen) });
    expect(await check()).toBeNull();
    expect(seen.every((a) => a[0] === "C:\\h.exe")).toBe(true);
  });
  test("without the helper: absent only when the services' read says so; a read that fails counts as present (refused)", async () => {
    const seen: string[][] = [];
    expect(await makeWinfspCheck({ ...base, helper: null, exec: async (a) => { seen.push([...a]); return { code: 1, stdout: REG_NONE }; } })()).toBeNull();
    expect(seen.length).toBe(1);
    // reg.exe refused by a policy, a timeout, nothing printed: not "absent".
    expect(await makeWinfspCheck({ ...base, helper: null, exec: async () => ({ code: 1, stdout: "" }) })()).toContain("reinstall MOSS");
    expect(await makeWinfspCheck({ ...base, helper: null, exec: async () => ({ code: 1, stdout: "ERROR: Registry editing has been disabled by your administrator." }) })()).toContain("reinstall MOSS");
  });
  test("present (found by its driver service, whatever its folder): the helper's check with --load and every member, cached 2 s", async () => {
    let t = 0;
    const seen: string[][] = [];
    const check = makeWinfspCheck({ ...base, now: () => t, members: () => [{ name: "moss-sb-1", sid: "S-1-5-21-1-2-3-1100" }, { name: "moss-sb-net", sid: "S-1-5-21-1-2-3-1101" }], exec: execOf(REG_HAS, () => ({ code: 0, stdout: SAFE }), seen) });
    expect(await check()).toBeNull();
    t = 1000; await check();
    const runs = seen.filter((a) => a[0] === "C:\\h.exe");
    expect(runs.length).toBe(1);
    expect(runs[0]).toEqual([...winfspCheckArgs("C:\\h.exe", G), "--member", "moss-sb-1:S-1-5-21-1-2-3-1100", "--member", "moss-sb-net:S-1-5-21-1-2-3-1101"]);
    t = 2500; await check();
    expect(seen.filter((a) => a[0] === "C:\\h.exe").length).toBe(2);
  });
  test("the group is looked up at every look: a group made again is judged by its new SID", async () => {
    let t = 0;
    let g = G;
    const seen: string[][] = [];
    const check = makeWinfspCheck({ ...base, now: () => t, groupSid: () => g, exec: execOf(REG_HAS, () => ({ code: 0, stdout: SAFE }), seen) });
    await check();
    g = "S-1-5-21-1-2-3-1999"; t = 3000;
    await check();
    expect(seen.filter((a) => a[0] === "C:\\h.exe").map((a) => a[2])).toEqual([G, "S-1-5-21-1-2-3-1999"]);
  });
  test("failing: the repair is started once, the check read again until it passes", async () => {
    let t = 0;
    let repairs = 0;
    let healed = false;
    const check = makeWinfspCheck({ ...base, now: () => t, sleep: async (ms) => { t += ms; }, repair: async () => { repairs++; healed = true; return true; }, exec: execOf(REG_HAS, () => ({ code: healed ? 0 : 3, stdout: healed ? SAFE : UNSAFE })) });
    expect(await check()).toBeNull();
    expect(repairs).toBe(1);
  });
  test("failing and not healed: refused; no second repair within the minute", async () => {
    let t = 0;
    let repairs = 0;
    const check = makeWinfspCheck({ ...base, now: () => t, sleep: async (ms) => { t += ms; }, repairWaitMs: 3_000, repair: async () => { repairs++; return true; }, repairStatus: () => ({ outcome: "failed", at: new Date(t).toISOString() }), exec: execOf(REG_HAS, () => ({ code: 3, stdout: UNSAFE })) });
    expect(await check()).toContain("WinFsp+2027");
    t += 5_000;
    expect(await check()).toContain("WinFsp+2027");
    expect(repairs).toBe(1);
  });
  describe("a repair that is not done, failed, or could not start", () => {
    const REPAIRING = "MOSS is repairing its sandbox after a WinFsp change; try again in a moment";
    const T0 = 1_700_000_000_000;
    const at = (ms: number) => new Date(ms).toISOString();
    /** A check on a clock the sleeps move; the helper fails until `healAt` ms after the start (never: null). */
    const rig = (x: { healAt?: number | null; repair?: (() => Promise<boolean>) | null; status?: (now: number) => { outcome: string; at: string } | null; repairWaitMs?: number }) => {
      let t = T0;
      const check = makeWinfspCheck({
        ...base, now: () => t, sleep: async (ms) => { t += ms; },
        ...(x.repairWaitMs === undefined ? {} : { repairWaitMs: x.repairWaitMs }),
        repair: x.repair === undefined ? async () => true : x.repair,
        repairStatus: () => x.status?.(t) ?? null,
        exec: execOf(REG_HAS, () => (x.healAt != null && t - T0 >= x.healAt ? { code: 0, stdout: SAFE } : { code: 3, stdout: UNSAFE })),
      });
      return { check, time: () => t - T0, advance: (ms: number) => { t += ms; } };
    };
    test("started and not finished within the wait: says MOSS is repairing, and does not send the person to setup", async () => {
      const r = rig({ healAt: null });
      const v = await r.check();
      expect(v).toBe(REPAIRING);
      expect(v).not.toContain("as an administrator");
    });
    test("still repairing for a command that comes while it runs (no second start)", async () => {
      let starts = 0;
      const r = rig({ healAt: null, repairWaitMs: 5_000, repair: async () => { starts++; return true; } });
      await r.check();
      r.advance(3_000);
      expect(await r.check()).toBe(REPAIRING);
      expect(starts).toBe(1);
    });
    test("a status left by an earlier repair does not count as this one's end", async () => {
      const r = rig({ healAt: null, status: () => ({ outcome: "failed", at: at(T0 - 600_000) }) });
      expect(await r.check()).toBe(REPAIRING);
    });
    test("cannot be started (no task): the setup sentence", async () => {
      const v = await rig({ healAt: null, repair: null }).check();
      expect(v).toContain("run `moss-core sandbox setup` again as an administrator");
      expect(v).not.toContain("repairing");
    });
    test("cannot be started (the run of the task fails): the setup sentence", async () => {
      const v = await rig({ healAt: null, repair: async () => false }).check();
      expect(v).toContain("run `moss-core sandbox setup` again as an administrator");
      expect(v).not.toContain("repairing");
    });
    test("its status says it failed: the setup sentence", async () => {
      const r = rig({ healAt: null, status: (now) => (now - T0 >= 5_000 ? { outcome: "failed", at: at(T0 + 5_000) } : null) });
      const v = await r.check();
      expect(v).toContain("run `moss-core sandbox setup` again as an administrator");
      expect(v).not.toContain("repairing");
    });
    test("its status says it ended with the check still failing: the setup sentence", async () => {
      const r = rig({ healAt: null, status: (now) => (now - T0 >= 5_000 ? { outcome: "foreign", at: at(T0 + 5_000) } : null) });
      expect(await r.check()).toContain("as an administrator");
    });
    test("the wait is 60 s: a repair that finishes at 45 s lets the command run", async () => {
      const r = rig({ healAt: 45_000 });
      expect(await r.check()).toBeNull();
      expect(r.time()).toBeGreaterThanOrEqual(45_000);
      expect(r.time()).toBeLessThan(60_000);
    });
    test("a repair that finishes after the 60 s wait is still reported as repairing", async () => {
      const r = rig({ healAt: 75_000 });
      expect(await r.check()).toBe(REPAIRING);
      expect(r.time()).toBeGreaterThanOrEqual(60_000);
      expect(r.time()).toBeLessThan(70_000);
    });
    test("a repair that ends while a look is reading: the check is read once more, and the command runs", async () => {
      let t = T0;
      let ended = false;
      const check = makeWinfspCheck({
        ...base, now: () => t, sleep: async (ms) => { t += ms; },
        repair: async () => true,
        repairStatus: () => (ended ? { outcome: "stamped", at: at(t) } : null),
        exec: execOf(REG_HAS, () => {
          if (ended) return { code: 0, stdout: SAFE };
          // The look at 5 s reads the state from before the change; the repair stamps its end before that look answers.
          if (t - T0 >= 5_000) ended = true;
          return { code: 3, stdout: UNSAFE };
        }),
      });
      expect(await check()).toBeNull();
    });
  });
  test("present with no helper: refused (reinstall MOSS); with no sandbox group: refused, naming the group and setup", async () => {
    expect(await makeWinfspCheck({ ...base, helper: null, exec: execOf(REG_HAS, () => ({ code: 0, stdout: "" })) })()).toContain("reinstall MOSS");
    const g = await makeWinfspCheck({ ...base, groupSid: () => null, exec: execOf(REG_HAS, () => ({ code: 0, stdout: "" })) })();
    expect(g).toContain("sandbox-runtime-users");
    expect(g).toContain("sandbox setup` again");
  });
});

describe("the SYSTEM script and its tasks", () => {
  test("refuses what isn't a SID or a hex nonce", () => {
    expect(() => winfspEditScript({ mode: "add", groupSid: "Everyone", ownerSid: OWNER, dir: "C:\\p", nonce: "ab".repeat(8) })).toThrow();
    expect(() => winfspEditScript({ mode: "add", groupSid: G, ownerSid: OWNER, dir: "C:\\p", nonce: "zz'; rm" })).toThrow();
  });
  test("the record is saved before any change; only WinFsp's own value or none is stamped; repair does nothing without a stamp", () => {
    const s = winfspEditScript({ mode: "add", groupSid: G, ownerSid: OWNER, dir: "C:\\o'x", nonce: "ab".repeat(8) });
    const saved = s.indexOf("# The record first; then the changes.\n  Save $recordPath $rec");
    expect(saved).toBeGreaterThan(0);
    expect(saved).toBeLessThan(s.indexOf("$k.SetValue('Security', [byte[]]$new"));
    expect(s).toContain("$kind -eq 'other' -and -not $matchesPrior");
    expect(s).toContain("C:\\o''x");
    const r = winfspEditScript({ mode: "repair", groupSid: null, ownerSid: OWNER, dir: "C:\\p", nonce: null });
    expect(r).toContain("$prior.outcome -eq 'stamped'");
    expect(r).toContain("$prior.outcome -eq 'pending' -and $prior.class.after");
    expect(r).toContain("Get-LocalGroup -Name 'sandbox-runtime-users'");
  });
  test("remove puts the class back from a record a cut-off setup left (pending), as from a finished or failed one", () => {
    const s = winfspEditScript({ mode: "remove", groupSid: G, ownerSid: OWNER, dir: "C:\\p", nonce: "ab".repeat(8) });
    expect(s).toContain("$prior.outcome -eq 'stamped' -or $prior.outcome -eq 'failed' -or $prior.outcome -eq 'pending'");
  });
  test("the repair task: the owner may start it, the sandbox group is denied first", () => {
    const s = decode(winfspRegisterTaskArgs({ name: winfspRepairTaskName(OWNER), script: "C:\\p\\winfsp-repair.ps1", systemRoot: "C:\\Windows", ownerSid: OWNER, denyGroupSid: G }));
    expect(s).toContain(`'(D;;GA;;;${G})'`);
    expect(s).toContain(`(A;;GRGX;;;${OWNER})`);
    expect(s).toContain("-UserId 'S-1-5-18'");
    const one = decode(winfspRegisterTaskArgs({ name: winfspTaskName(OWNER), script: "C:\\p\\winfsp-edit.ps1", systemRoot: "C:\\Windows" }));
    expect(one).not.toContain("SetSecurityDescriptor");
  });
  test("the tasks are named per owner", () => {
    expect(winfspTaskName(OWNER)).toBe(`MOSS WinFsp Block ${OWNER}`);
    expect(winfspRepairTaskName(OWNER)).toBe(`MOSS WinFsp Repair ${OWNER}`);
    expect(() => winfspRepairTaskName("x")).toThrow();
  });
});

describe("the SYSTEM script adopts MOSS's own deny only with nothing else on the class, and says why it failed", () => {
  const add = winfspEditScript({ mode: "add", groupSid: G, ownerSid: OWNER, dir: "C:\\p", nonce: "ab".repeat(8) });
  test("no usable record, MOSS's deny on the class: the deny is taken out, and only exactly WinFsp's own value left is adopted", () => {
    expect(add).toContain("$left = (Full $c.value).Replace('(D;;FA;;;' + $kind.Substring(5) + ')', '')");
    expect(add).toContain("$mode -eq 'add' -and (($left -ceq (Full (Bytes $default))) -or ($left -ceq (Full (Bytes ('O:SYG:SY' + $default)))))");
    // Anything else keeps the refusal, with its sentence.
    expect(add).toContain("else { Refuse 'unrecorded' 'MOSS''s deny is on WinFsp''s device class but there is no record of what was there before; nothing was changed' }");
    // The value taken out is what the record keeps as before; the keys it sits in are recorded as there.
    expect(add).toContain("$rec.class.previous = if ($null -ne $adopted) { $adopted } else { B64 $c.value }");
    expect(add).toContain("$rec.class.keyExisted = $c.key; $rec.class.classKeyExisted = $classKeyHere");
    // 'foreign' is decided before, unchanged.
    expect(add.indexOf("Refuse 'foreign'")).toBeLessThan(add.indexOf("$adopted = $null"));
  });
  test.skipIf(process.platform !== "win32")("a save that meets another reader of the file waits for it and is saved; another kind of failure is said at once", () => {
    const put = add.slice(add.indexOf("function Put("), add.indexOf("function Save("));
    const dir = mkdtempSync(join(tmpdir(), "winfsp-put-"));
    try {
      const file = join(dir, "record.json");
      writeFileSync(file, "old");
      const script = `$ErrorActionPreference = 'Stop'\n${put}
$held = [IO.File]::Open('${file}', 'Open', 'Read', 'None')
$later = [PowerShell]::Create().AddScript({ param($h) Start-Sleep -Milliseconds 900; $h.Dispose() }).AddArgument($held)
$null = $later.BeginInvoke()
Put '${file}' 'new'
try { Put 'nosuchdrive:\\x' 'new'; 'saved' } catch { 'refused' }`;
      const t0 = Date.now();
      const r = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "pipe" });
      expect(r.stderr.toString()).toBe("");
      expect(r.stdout.toString().trim()).toBe("refused");
      expect(readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim()).toBe("new");
      expect(Date.now() - t0).toBeGreaterThan(800);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);
  test("the repair never adopts (the adoption is for setup only), and the service strip takes our deny out after any flags", () => {
    const r = winfspEditScript({ mode: "repair", groupSid: null, ownerSid: OWNER, dir: "C:\\p", nonce: null });
    expect(r).toContain("$mode -eq 'add' -and (($left");
    expect(r).toContain("(?<=D:[A-Z]*)");
  });
  test("a failure anywhere is written: into its own record once that is saved (the last saves included), else into the failure note", () => {
    expect(add).toContain("$recSaved = $true");
    expect(add).toContain("Save $recordPath $rec; $recFinal = $true");
    expect(add).toContain("elseif ($recSaved -and -not $recFinal) { $rec.outcome = 'failed'; $rec.reason = $why; $rec.done = $true; Save $recordPath $rec");
    expect(add).toContain("elseif (-not $recSaved) { Save $failedPath @{ done = $true; outcome = 'failed'; reason = $why } }");
    expect(add).toContain("$failedPath = Join-Path $dir 'winfsp-failed.json'");
    // The body is inside the try whose catch writes it; the catch is the script's last statement.
    expect(add.indexOf("try {\n$group =")).toBeGreaterThan(0);
    expect(add.trimEnd().endsWith("exit 0\n}")).toBe(true);
    const rm = winfspEditScript({ mode: "remove", groupSid: G, ownerSid: OWNER, dir: "C:\\p", nonce: "ab".repeat(8) });
    expect(rm).toContain("if ($mode -eq 'remove') { if ($null -eq $res)");
    expect(rm).toContain("$null -ne $prior.class.after");
  });
});

describe("the caller says why a setup or removal gave no result", () => {
  const NONCE = "ab".repeat(8);
  const POOL = "C:\\pool";
  const REC = winfspStatePath(POOL);
  const FAILED = winfspFailedPath(POOL);
  const RM = "C:\\pool\\winfsp-remove.json";
  const stampedRec = (extra: object = {}) => JSON.stringify({ nonce: NONCE, done: true, outcome: "stamped", groupSid: G, services: [], class: { keyExisted: true, previous: null, after: null }, at: "x", ...extra });
  /** Deps whose `/Run` runs `onRun` (what the SYSTEM task would write); every exec is logged. */
  const rig = (onRun: (files: Map<string, string>) => void, x: { endCode?: number; scripts?: string[] } = {}) => {
    const files = new Map<string, string>();
    const calls: string[][] = [];
    const deps: WinfspEditDeps = {
      poolDir: POOL, ownerSid: OWNER, groupSid: G, systemRoot: "C:\\Windows", nonce: () => NONCE,
      sleep: async () => { await new Promise((r) => setTimeout(r, 2)); },
      exec: async (argv) => {
        calls.push([...argv]);
        if (argv[0]!.endsWith("schtasks.exe") && argv[1] === "/Run") onRun(files);
        if (argv[0]!.endsWith("schtasks.exe") && argv[1] === "/End") return { code: x.endCode ?? 0, out: "" };
        if (argv[0]!.endsWith("schtasks.exe") && argv[1] === "/Query") return { code: 1, out: "" };
        return { code: 0, out: "" };
      },
      readFile: (p) => files.get(p) ?? null,
      writeFile: (p, t) => { files.set(p, t); x.scripts?.push(t); return true; },
      removeFile: (p) => { files.delete(p); },
    };
    return { deps, files, calls, schtasks: () => calls.filter((c) => c[0]!.endsWith("schtasks.exe")).map((c) => c[1]!) };
  };
  test("a finished record is the result; the task is deleted and not ended", async () => {
    const r = rig((f) => f.set(REC, stampedRec()));
    const out = await winfspSetup(r.deps, 1000);
    expect(out.ok).toBe(true);
    expect(r.schtasks()).toEqual(["/Run", "/Delete"]);
  });
  test("the script's own failure in its record is the reason, at once", async () => {
    const r = rig((f) => f.set(REC, stampedRec({ outcome: "failed", reason: "the record could not be saved" })));
    const t0 = Date.now();
    const out = await winfspSetup(r.deps, 60_000);
    expect(out.ok).toBe(false);
    expect(out.why).toBe("the setup failed: the record could not be saved");
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r.schtasks()).toEqual(["/Run", "/Delete"]);
  });
  test("a failure the script wrote before it had a record of its own (the failure note) is the reason, at once; a record already there is not the answer", async () => {
    const r = rig((f) => f.set(FAILED, JSON.stringify({ nonce: NONCE, done: true, outcome: "failed", reason: "sc sdshow WinFsp (exit 5)" })));
    r.files.set(REC, stampedRec({ nonce: "00".repeat(8) }));
    const out = await winfspSetup(r.deps, 60_000);
    expect(out.ok).toBe(false);
    expect(out.why).toBe("the setup failed: sc sdshow WinFsp (exit 5)");
  });
  test("a stale failure note from an earlier run is removed before the run and never taken", async () => {
    const r = rig(() => {});
    r.files.set(FAILED, JSON.stringify({ nonce: "00".repeat(8), done: true, outcome: "failed", reason: "old" }));
    const out = await winfspSetup(r.deps, 30);
    expect(r.files.has(FAILED)).toBe(false);
    expect(out.why).not.toContain("old");
  });
  test("still working at the end of the wait: the reason says what its record says, and the task is ended before it is deleted", async () => {
    const r = rig((f) => f.set(REC, stampedRec({ done: false, outcome: "pending" })));
    const out = await winfspSetup(r.deps, 1000);
    expect(out.ok).toBe(false);
    expect(out.why).toBe("the setup was still working after 1 s (its record says pending); the task was ended");
    expect(r.schtasks()).toEqual(["/Run", "/End", "/Delete"]);
  });
  test("no record from this run (none, or one of another run): the reason says so, and the task is ended", async () => {
    const none = rig(() => {});
    const a = await winfspSetup(none.deps, 1000);
    expect(a.why).toBe("the setup left no record from this run after 1 s (the task did not start, or stopped before it saved one); the task was ended");
    expect(none.schtasks()).toEqual(["/Run", "/End", "/Delete"]);
    const other = rig((f) => f.set(REC, stampedRec({ nonce: "00".repeat(8) })));
    expect((await winfspSetup(other.deps, 50)).why).toContain("left no record from this run");
  });
  test("a task that could not be ended is said so", async () => {
    const r = rig(() => {}, { endCode: 1 });
    expect((await winfspSetup(r.deps, 50)).why).toContain("the task could not be ended");
  });
  test("a removal says the same: its failure, and its wait", async () => {
    const failed = rig((f) => f.set(RM, JSON.stringify({ nonce: NONCE, done: true, ok: false, reason: "sc sdset WinFsp (exit 5)", services: [], class: {} })));
    failed.files.set(REC, stampedRec());
    const out = await winfspRemove(failed.deps, 1000);
    expect(out.ok).toBe(false);
    expect(out.why).toBe("the removal failed: sc sdset WinFsp (exit 5)");
    const silent = rig(() => {});
    silent.files.set(REC, stampedRec());
    const s = await winfspRemove(silent.deps, 50);
    expect(s.why).toContain("the removal left no record from this run");
    expect(s.why).toContain("the task was ended");
  });
  test("the script's text can be supplied (a row's seam); the default is the product's", async () => {
    const own: string[] = [];
    const a = rig((f) => f.set(REC, stampedRec()), { scripts: own });
    await winfspSetup({ ...a.deps, editScript: () => "# a row's script" }, 1000);
    expect(own[0]).toBe("# a row's script");
    const dflt: string[] = [];
    const d = rig((f) => f.set(REC, stampedRec()), { scripts: dflt });
    await winfspSetup(d.deps, 1000);
    expect(dflt[0]).toContain("$failedPath = Join-Path $dir");
  });
});
