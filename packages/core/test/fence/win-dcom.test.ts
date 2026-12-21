import { describe, expect, test } from "bun:test";
import { dcomProbeArgs, reapConfirmed, reapAllConfirmed, settleDcomEdit, dcomEditArgs, registerReapTaskArgs, reapTaskQueryArgs, parseReapTaskQuery, DCOM_ABSENT_REFUSAL, dcomProblem, denyFirst, parseRegValue, regBinary, sdDacl, type DcomReads, type DcomState } from "../../src/fence/win-dcom";

import { ace, sd, GROUP, EVERYONE } from "./dcom-fixtures";

describe("the COM block's reading of the machine's launch and access restrictions", () => {
  test("a descriptor's DACL is read in order; the deny for the group first is found, an allow before it is not a deny", () => {
    const denyThenAllow = sd([ace(1, 0, 0x1f, GROUP), ace(0, 0, 0x1f, EVERYONE)]);
    expect(sdDacl(denyThenAllow)).toEqual([{ type: 1, flags: 0, mask: 0x1f, sid: GROUP }, { type: 0, flags: 0, mask: 0x1f, sid: EVERYONE }]);
    expect(denyFirst(denyThenAllow, GROUP, 0x1f)).toBe(true);
    expect(denyFirst(sd([ace(0, 0, 0x1f, EVERYONE), ace(1, 0, 0x1f, GROUP)]), GROUP, 0x1f)).toBe(false); // an allow placed first wins in COM's check
    expect(denyFirst(sd([ace(1, 0, 0x3, GROUP)]), GROUP, 0x1f)).toBe(false); // too few rights
    expect(denyFirst(sd([ace(1, 0, 0x1f, "S-1-5-21-1111-2222-3333-1008")]), GROUP, 0x1f)).toBe(false); // another SID
    expect(denyFirst(sd([ace(1, 0x10, 0x1f, GROUP)]), GROUP, 0x1f)).toBe(false); // an inherited entry is not ours
    expect(denyFirst(null, GROUP, 0x1f)).toBe(false);
  });
  test("a descriptor with no DACL (everyone allowed), or one that does not parse whole, is never a deny", () => {
    expect(sdDacl(sd([], { dacl: false }))).toBeNull();
    expect(denyFirst(sd([], { dacl: false }), GROUP, 0x1f)).toBe(false);
    const truncated = sd([ace(1, 0, 0x1f, GROUP)]).slice(0, 44);
    expect(sdDacl(truncated)).toBeNull();
    expect(sdDacl(new Uint8Array([1, 2, 3]))).toBeNull();
  });
  test("an entry of another shape is skipped by its size and never matches", () => {
    const callback = [9, 0, 12, 0, 0x1f, 0, 0, 0, 1, 2, 3, 4]; // a made-up shape of 12 bytes
    const list = sd([ace(1, 0, 0x1f, GROUP), callback, ace(0, 0, 0x1f, EVERYONE)]);
    expect(sdDacl(list)!.map((a) => a.type)).toEqual([1, 9, 0]);
    expect(denyFirst(list, GROUP, 0x1f)).toBe(true);
  });
  test("reg query output: a binary value's bytes, a text value, nothing", () => {
    const out = "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Ole\r\n    MachineLaunchRestriction    REG_BINARY    010004\r\n\r\n";
    expect(parseRegValue(out, "MachineLaunchRestriction")).toEqual({ type: "REG_BINARY", data: "010004" });
    expect(regBinary(parseRegValue(out, "MachineLaunchRestriction"))).toEqual(Uint8Array.from([1, 0, 4]));
    expect(parseRegValue("ERROR: The system was unable to find the specified registry key or value.", "MachineLaunchRestriction")).toBeNull();
    expect(regBinary({ type: "REG_SZ", data: "O:BA" })).toBeNull();
    expect(regBinary({ type: "REG_BINARY", data: "zz" })).toBeNull();
  });
  const state: DcomState = { groupSid: GROUP, specs: {}, probe: "refused", at: "x" };
  const good: DcomReads = { policy: [null], local: [sd([ace(1, 0, 0x1f, GROUP), ace(0, 0, 0x1f, EVERYONE)])] };
  test("the block is in place only when the launch list carries the deny first, no policy overrides, and setup's probe was refused", () => {
    expect(dcomProblem(state, good)).toBeNull();
    expect(dcomProblem(null, good)).toContain("Settings");
    expect(dcomProblem({ ...state, probe: "activated" }, good)).toContain("did not stop");
    expect(dcomProblem(state, { ...good, policy: ["O:BAD:(A;;0x1f;;;WD)"] })).toContain("group policy");
    expect(dcomProblem(state, { ...good, local: [null] })).toContain("MachineLaunchRestriction"); // the list reset (absent)
    expect(dcomProblem(state, { ...good, local: [sd([ace(0, 0, 0x1f, EVERYONE), ace(1, 0, 0x1f, GROUP)])] })).toContain("MachineLaunchRestriction"); // our deny not first
    expect(dcomProblem(state, { ...good, local: [null] })).toContain("does not carry");
  });
  describe("reapConfirmed: the answer a spawner waits for between a command's return and its stamps coming off", () => {
    const mk = (o: { execCode?: number; word?: (cutoff: string) => string | null; writable?: boolean; owner?: string | null }) => {
      const files = new Map<string, string>();
      const log: string[] = [];
      return { log, deps: {
        ownerSid: o.owner === undefined ? "S-1-5-21-1" : o.owner, leasesDir: "C:\\pool",
        async exec(argv: readonly string[]) { log.push(argv.join(" ")); return { code: o.execCode ?? 0 }; },
        readFile: (p: string) => { if (p.endsWith(".reaped")) { const c = files.get("cutoff"); return c === undefined || o.word === undefined ? null : o.word(c); } return files.get(p) ?? null; },
        writeFile: (p: string, t: string) => { if (o.writable === false) return false; files.set(p.endsWith(".reap") ? "cutoff" : p, t); return true; },
      } };
    };
    test("confirmed when the task writes this request's cutoff", async () => {
      const m = mk({ word: (c) => c });
      expect(await reapConfirmed(m.deps, "moss-sb-aaaaaa-1", 2_000)).toBe(true);
      expect(m.log.some((l) => l.includes("schtasks") && l.includes("/run"))).toBe(true);
    });
    test("not confirmed: the task is missing or disabled (schtasks exits non-zero), no word within the time, an older word, no cutoff file, an unknown owner; never a throw", async () => {
      expect(await reapConfirmed(mk({ execCode: 1, word: (c) => c }).deps, "moss-sb-aaaaaa-1", 2_000)).toBe(false);
      expect(await reapConfirmed(mk({ word: () => null }).deps, "moss-sb-aaaaaa-1", 300)).toBe(false);
      expect(await reapConfirmed(mk({ word: () => "1" }).deps, "moss-sb-aaaaaa-1", 300)).toBe(false);
      expect(await reapConfirmed(mk({ writable: false, word: (c) => c }).deps, "moss-sb-aaaaaa-1", 300)).toBe(false);
      expect(await reapConfirmed(mk({ owner: null, word: (c) => c }).deps, "moss-sb-aaaaaa-1", 300)).toBe(false);
      const thrower = { ...mk({}).deps, exec: async () => { throw new Error("boom"); } };
      expect(await reapConfirmed(thrower, "moss-sb-aaaaaa-1", 300)).toBe(false);
    });
  });
});

const decode = (args: readonly string[]): string => Buffer.from(args[args.length - 1]!, "base64").toString("utf16le");

describe("the COM edit and the reap task, as the reviewers asked", () => {
  test("an ABSENT MachineLaunchRestriction is refused, never filled in: the add script fails with the plain message and writes no default list", () => {
    const add = decode(dcomEditArgs("add", null));
    expect(add).toContain("if (-not $existed) { Fail 6 ");
    expect(add).toContain("won''t create one");
    expect(DCOM_ABSENT_REFUSAL).toContain("won't create one");
    expect(add).not.toContain(";;;WD)");
    expect(add).not.toContain("O:BAG:BAD:(A;");
  });
  test("remove: a recorded state with no original (existed, original null) falls through to taking only our entries out, and a value that did not exist is deleted", () => {
    const rm = decode(dcomEditArgs("remove", null));
    expect(rm).toContain("Set-ItemProperty -LiteralPath $ole -Name $s.name -Value ([Convert]::FromBase64String($prev.original)) -Type Binary; continue");
    expect(rm).toContain("elseif (-not $prev.existed) { Remove-ItemProperty -LiteralPath $ole -Name $s.name; continue }");
    expect(rm).toContain("for ($i = $sd.DiscretionaryAcl.Count - 1;"); // the fall-through: our entries only
  });
  test("the reap task is on demand only: no trigger, no repetition, one instance at a time and one queued", () => {
    const reg = decode(registerReapTaskArgs({ exe: "C:\\moss-core.exe", ownerSid: "S-1-5-21-1-2-3-1003" }));
    expect(reg).not.toContain("Trigger");
    expect(reg).not.toContain("Repetition");
    expect(reg).toContain("-MultipleInstances Queue");
  });
  test("the group's SID NOW must be the one the deny names: a group made again (a new SID) with the old deny still first is refused, as is one that can't be found", () => {
    const st: DcomState = { groupSid: GROUP, specs: {}, probe: "refused", at: "x" };
    const reads: DcomReads = { policy: [null], local: [sd([ace(1, 0, 0x1f, GROUP), ace(0, 0, 0x1f, EVERYONE)])] };
    expect(dcomProblem(st, { ...reads, currentGroupSid: GROUP })).toBeNull();
    expect(dcomProblem(st, reads)).toBeNull(); // not looked up (a test)
    expect(dcomProblem(st, { ...reads, currentGroupSid: "S-1-5-21-1111-2222-3333-1999" })).toContain("made again");
    expect(dcomProblem(st, { ...reads, currentGroupSid: null })).toContain("can't be found");
  });
  test("setup's COM edit is awaited whatever happens next and its state recorded the moment it has succeeded; a failed edit records nothing", async () => {
    const recorded: string[] = [];
    const state = { groupSid: GROUP, specs: {}, probe: "not-run", at: "x" };
    const okOut = JSON.stringify({ ok: true, state });
    let resolve!: (v: { code: number; out: string }) => void;
    const pending = new Promise<{ code: number; out: string }>((r) => { resolve = r; });
    const settled = settleDcomEdit(pending, async (st) => { recorded.push(st.groupSid); });
    expect(recorded).toEqual([]); // still pending: nothing recorded yet
    resolve({ code: 0, out: `noise\n${okOut}\n` });
    const r = await settled;
    expect(r.edit.ok).toBe(true);
    expect(recorded).toEqual([GROUP]); // recorded before settle returns
    const bad = await settleDcomEdit(Promise.resolve({ code: 6, out: JSON.stringify({ ok: false, reason: "x" }) }), async () => { recorded.push("bad"); });
    expect(bad.edit.ok).toBe(false);
    expect(recorded).toEqual([GROUP]);
  });
  test("the engine's start reap asks once for every account and is confirmed only when every account's word matches", async () => {
    const files = new Map<string, string>();
    let runs = 0;
    const deps = {
      ownerSid: "S-1-5-21-1-2-3-1003", leasesDir: "C:\\pool",
      exec: async () => { runs++; for (const [k, v] of [...files]) if (k.endsWith(".reap")) files.set(k.replace(/\.reap$/, ".reaped"), v); return { code: 0 }; },
      readFile: (f: string) => files.get(f) ?? null,
      writeFile: async (f: string, t: string) => { files.set(f, t); return true; },
    };
    expect([...(await reapAllConfirmed(deps, ["moss-sb-a-1", "moss-sb-a-2"], 2_000))].sort()).toEqual(["moss-sb-a-1", "moss-sb-a-2"]);
    expect(runs).toBe(1);
    files.clear();
    const asyncReads = { ...deps, readFile: async (path: string) => deps.readFile(path) };
    expect([...(await reapAllConfirmed(asyncReads, ["moss-sb-a-1"], 2_000))]).toEqual(["moss-sb-a-1"]);
    const silent = { ...deps, exec: async () => { runs++; return { code: 0 }; } };
    files.clear();
    expect((await reapAllConfirmed(silent, ["moss-sb-a-1"], 300)).size).toBe(0); // timed out: nothing confirmed
    expect((await reapAllConfirmed({ ...deps, ownerSid: null }, ["moss-sb-a-1"], 300)).size).toBe(0);
    expect((await reapAllConfirmed({ ...deps, exec: async () => ({ code: 1 }) }, ["moss-sb-a-1"], 300)).size).toBe(0); // the task failed
    // One account of two confirmed: the task answers only for the first.
    files.clear();
    const partial = { ...deps, exec: async () => { for (const [k, v] of [...files]) if (k.endsWith("moss-sb-a-1.reap")) files.set(k.replace(/\.reap$/, ".reaped"), v); return { code: 0 }; } };
    expect([...(await reapAllConfirmed(partial, ["moss-sb-a-1", "moss-sb-a-2"], 300))]).toEqual(["moss-sb-a-1"]);
  });
});

describe("the reap task's status lookup: missing, disabled and a failed lookup are told apart", () => {
  const row = (status: string, scheduledState: string) => `"HOST","\\MOSS Sandbox Reap S-1-5-21-1-2-3-1003","N/A","${status}","Interactive/Background","19/12/2026 10:00:00","0","SYSTEM","C:\\Program Files\\MOSS Sandbox\\x\\moss-core.exe sandbox reap","","","${scheduledState}","N/A","","S-1-5-18","N/A","N/A"\r\n`;
  test("the query names the task for this owner, in the verbose CSV form whose row is parsed positionally", () => {
    expect(reapTaskQueryArgs("S-1-5-21-1-2-3-1003")).toEqual(["schtasks", "/query", "/tn", "MOSS Sandbox Reap S-1-5-21-1-2-3-1003", "/fo", "csv", "/v", "/nh"]);
  });
  test("a task that is there reads as present with its status; a comma inside a quoted field does not shift the row", () => {
    expect(parseReapTaskQuery(0, row("Ready", "Enabled"))).toEqual({ kind: "present", status: "Ready" });
    expect(parseReapTaskQuery(0, row("Running", "Enabled"))).toEqual({ kind: "present", status: "Running" });
    expect(parseReapTaskQuery(0, row("Ready", "Enabled").replace("sandbox reap", "sandbox reap, again"))).toEqual({ kind: "present", status: "Ready" });
  });
  test("disabled reads from the status word or the scheduled-task state", () => {
    expect(parseReapTaskQuery(0, row("Disabled", "Disabled"))).toEqual({ kind: "disabled", status: "Disabled" });
    expect(parseReapTaskQuery(0, row("Ready", "Disabled")).kind).toBe("disabled");
  });
  test("schtasks saying it cannot find the task is missing; any other failed lookup is the lookup failing, with what it said", () => {
    expect(parseReapTaskQuery(1, "ERROR: The system cannot find the file specified.\r\n")).toEqual({ kind: "missing" });
    expect(parseReapTaskQuery(124, "schtasks didn't finish in 30 s and was ended")).toEqual({ kind: "failed", detail: "exit 124: schtasks didn't finish in 30 s and was ended" });
    expect(parseReapTaskQuery(1, "")).toEqual({ kind: "failed", detail: "exit 1" });
    expect(parseReapTaskQuery(1, "ERROR: The RPC server is unavailable.\r\n").kind).toBe("failed");
  });
  test("an answer that does not parse is a failed lookup, never a missing task", () => {
    expect(parseReapTaskQuery(0, "").kind).toBe("failed");
    expect(parseReapTaskQuery(0, "garbage\r\n").kind).toBe("failed");
    expect(parseReapTaskQuery(0, `"HOST","\\MOSS Sandbox Reap S-1-5-21-1-2-3-1003"\r\n`).kind).toBe("failed");
  });
});

describe("setup's COM probe launches a pool account with its loopback mode", () => {
  test("the probe names --allow-loopback when asked (srt-win refuses a launch that names the other mode), and is as before when not", () => {
    const o = { launcher: "C:\\srt-win.exe", systemRoot: "C:\\Windows", user: "moss-sb-abcdef-1" };
    expect(dcomProbeArgs({ ...o, allowLoopback: true }).slice(0, 6)).toEqual(["C:\\srt-win.exe", "exec", "--quiet", "--user", "moss-sb-abcdef-1", "--allow-loopback"]);
    expect(dcomProbeArgs(o)).not.toContain("--allow-loopback");
  });
});
