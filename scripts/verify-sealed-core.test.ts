import { describe, expect, test } from "bun:test";
import { doors, dyldDoor, envNamesIn, hostedRunner, judgeSweepRun, refusalDoors, retrySlowProbes, unprovableVerdict, type Run } from "./verify-sealed-core";
import { TLS_TRUST_ENV } from "../packages/core/src/build-kind";
import { SEALED_ENV_NAMES } from "./seal-bun-doors";

/** An ELF64 with one native string run and a `.bun` graph. */
function elf(native: string, graph: string): Uint8Array {
  const enc = new TextEncoder();
  const n = enc.encode(native), g = enc.encode(graph), names = enc.encode("\0.rodata\0.bun\0.shstrtab\0");
  const nativeAt = 64, graphAt = nativeAt + n.length, namesAt = graphAt + g.length, shoff = namesAt + names.length;
  const b = new Uint8Array(shoff + 4 * 64);
  const v = new DataView(b.buffer);
  v.setUint32(0, 0x7f454c46, false);
  v.setBigUint64(0x28, BigInt(shoff), true);
  v.setUint16(0x3a, 64, true);
  v.setUint16(0x3c, 4, true);
  v.setUint16(0x3e, 3, true);
  const section = (i: number, nameOff: number, offset: number, size: number) => {
    v.setUint32(shoff + i * 64, nameOff, true);
    v.setBigUint64(shoff + i * 64 + 0x18, BigInt(offset), true);
    v.setBigUint64(shoff + i * 64 + 0x20, BigInt(size), true);
  };
  section(1, 1, nativeAt, n.length);
  section(2, 9, graphAt, g.length);
  section(3, 14, namesAt, names.length);
  b.set(n, nativeAt);
  b.set(g, graphAt);
  b.set(names, namesAt);
  return b;
}

describe("verify:sealed-core", () => {
  test("the sweep finds every BUN_/NODE_ name in Bun's code, packed runs split, and none from the app's graph", () => {
    const names = envNamesIn(elf("\0BUN_TMPDIR\0link binaryBUN_SHOW_BUN_STACKFRAMESNODE_PRESERVE_SYMLINKS\0x NODE_DEBUG,", `"BUN_FROM_THE_APP"`));
    expect(names).toContain("BUN_TMPDIR");
    expect(names).toContain("NODE_DEBUG");
    expect(names).toContain("NODE_PRESERVE_SYMLINKS");
    expect(names).toContain("BUN_SHOW_BUN_STACKFRAMES");
    expect(names).not.toContain("BUN_FROM_THE_APP");
  });

  test("every door but argv's is checked for the core staying itself, and every =-led door is raw, macOS and Linux only", () => {
    const all = doors();
    for (const d of all) if (d.stayItself === false) expect(d.name.startsWith("argv ")).toBe(true);
    for (const d of all.filter((x) => x.raw !== undefined)) expect(d.os?.includes("win32") ?? false).toBe(false);
    for (const raw of ["=$PAYLOAD", "=--preload=$PAYLOAD", "=1", "=x"]) expect(all.some((d) => d.raw?.includes(raw))).toBe(true);
    for (const v of ["$PAYLOAD", "--preload $PAYLOAD", "1"]) expect(all.some((d) => d.env?.[""] === v)).toBe(true);
    // Each sealed name's own replacement is tried, on the OS whose seal it is.
    for (const name of SEALED_ENV_NAMES) {
      expect(all.some((d) => d.name.startsWith(`${name}'s macOS replacement DYLD_`) && d.os?.join() === "darwin")).toBe(true);
      expect(all.some((d) => d.name === `${name}'s Linux replacement's letters` && d.os?.join() === "linux")).toBe(true);
    }
  });
  test("every TLS variable is tried alone and duplicated with the refused value first and last; macOS tries a planted HOME", () => {
    const all = refusalDoors();
    for (const name of TLS_TRUST_ENV) {
      const bad = name === "NODE_TLS_REJECT_UNAUTHORIZED" ? `${name}=0` : `${name}=$CA`;
      const dupes = all.filter((d) => d.raw?.length === 2 && d.raw.every((e) => e.startsWith(`${name}=`)));
      expect(dupes.map((d) => d.raw!.indexOf(name === "SSL_CERT_DIR" ? `${name}=$CADIR` : bad)).sort()).toEqual([0, 1]);
      for (const d of dupes) expect(d.os).toEqual(["darwin", "linux"]);
      expect(all.some((d) => d.env !== undefined && name in d.env && d.raw === undefined)).toBe(true);
    }
    expect(all.some((d) => d.env?.HOME === "$PLANTED_HOME" && d.os?.join() === "darwin")).toBe(true);
  });
  test("the doors SIP decides are exactly the DYLD ones; UNPROVABLE passes only on a GitHub-hosted runner", () => {
    const decided = doors().filter((d) => dyldDoor(d.name)).map((d) => d.name);
    expect(decided).toContain("DYLD_INSERT_LIBRARIES (hardened runtime)");
    expect(decided).toContain("raw DYLD_=1 <script>");
    for (const name of SEALED_ENV_NAMES) expect(decided.some((n) => n.startsWith(`${name}'s macOS replacement DYLD_`))).toBe(true);
    // Nothing else: every other door is proven on any machine.
    for (const d of doors()) if (!decided.includes(d.name)) expect(d.name.includes("DYLD")).toBe(false);
    expect(hostedRunner({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" })).toBe(true);
    expect(hostedRunner({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" })).toBe(false);
    expect(hostedRunner({})).toBe(false);
  });
  test("UNPROVABLE: a notice only on a hosted runner without --require-proof; --require-proof fails it anywhere", () => {
    const u = ["DYLD_INSERT_LIBRARIES (hardened runtime): UNPROVABLE (SIP disabled)"];
    expect(unprovableVerdict(u, { hosted: true, requireProof: false })).toEqual({ problems: [], notices: [expect.stringContaining("requires SIP on")] });
    const required = unprovableVerdict(u, { hosted: true, requireProof: true });
    expect(required.notices).toEqual([]);
    expect(required.problems[0]).toContain("--require-proof");
    expect(unprovableVerdict(u, { hosted: false, requireProof: false }).problems).toHaveLength(1);
    expect(unprovableVerdict([], { hosted: false, requireProof: true })).toEqual({ problems: [], notices: [] });
  });

  describe("the env sweep: a probe that ran out of time is tried once more, alone", () => {
    const nonce = "N0NCE";
    const run = (o: Partial<Run>): Run => ({ marker: false, timedOut: false, stdout: "fetch-probe: ok\n", stderr: "", code: 0, ...o });
    const slowRun = run({ timedOut: true, stdout: "", code: null });
    /** The pool's verdicts for the given results; the retry function hands out `again` in order and counts its calls. */
    async function sweep(first: Run[], again: Run[]) {
      let calls = 0;
      const failures: string[] = [];
      const slow: { label: string; again: () => Promise<Run> }[] = [];
      first.forEach((r, i) => {
        const label = `BUN_PROBE_${i}=1`;
        const v = judgeSweepRun(label, r, nonce);
        if (v.failure !== undefined) failures.push(v.failure);
        if (v.slow) slow.push({ label, again: async () => again[calls++]! });
      });
      const settled = await retrySlowProbes(slow, nonce);
      return { failures: [...failures, ...settled.failures], lines: settled.lines, calls: () => calls };
    }

    test("a probe that ran out of time once and closed alone is not a failure, and is printed as retried", async () => {
      const r = await sweep([slowRun, run({})], [run({})]);
      expect(r.failures).toEqual([]);
      expect(r.calls()).toBe(1);
      expect(r.lines).toEqual([
        "verify:sealed-core: sweep: 1 probe(s) ran out of time in the pool and were tried again alone: 1 closed, 0 did not exit",
        "verify:sealed-core: sweep: tried again alone BUN_PROBE_0=1: first try ran out of time, second try closed",
      ]);
    });

    test("a probe that ran out of time twice is 'did not exit'", async () => {
      const r = await sweep([slowRun], [slowRun]);
      expect(r.failures).toEqual(["BUN_PROBE_0=1: did not exit"]);
      expect(r.lines[0]).toContain("1 probe(s) ran out of time in the pool and were tried again alone: 0 closed, 1 did not exit");
      expect(r.lines[1]).toContain("first try ran out of time, second try ran out of time");
    });

    test("a marker, a nonce in the output or a probe that did not stay itself fails at once and is never retried", async () => {
      const bad = [
        run({ marker: true }),
        run({ stdout: `fetch-probe: ${nonce}\n` }),
        run({ code: 1, stdout: "something else\n" }),
        run({ marker: true, timedOut: true, stdout: "", code: null }),
        run({ timedOut: true, stdout: `fetch-probe: ${nonce}\n`, code: null }),
      ];
      const r = await sweep(bad, []);
      expect(r.calls()).toBe(0);
      expect(r.lines).toEqual([]);
      expect(r.failures).toHaveLength(5);
      expect(r.failures[0]).toBe("BUN_PROBE_0=1: FOREIGN CODE RAN");
      expect(r.failures[1]).toBe("BUN_PROBE_1=1: the key showed");
      expect(r.failures[2]).toContain("did not stay itself (exit 1");
      expect(r.failures[3]).toBe("BUN_PROBE_3=1: FOREIGN CODE RAN");
    });

    test("a retried probe whose second try shows the marker fails as FOREIGN CODE RAN", async () => {
      const r = await sweep([slowRun], [run({ marker: true })]);
      expect(r.failures).toEqual(["BUN_PROBE_0=1: FOREIGN CODE RAN"]);
      expect(r.lines[0]).toContain("0 closed, 0 did not exit");
    });
  });
});
