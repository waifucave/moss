import { describe, expect, test } from "bun:test";
import { FULL_STEPS, IDLE_STEP, UPGRADE_STEPS, COPY_UPGRADE_STEPS } from "./steps";
import { OLD_HALF_STATE_STEPS, oldHalfRow } from "./state";
import { units, unitOf } from "./shards";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KEEP_STEPS, NO_LINK_SEAM, UPGRADE_KEPT_STEPS, keptPairGate, keptRoutineTag, keptRoutineWrong, linkSeamProblem, memoryNote, openSkyListed, pairingCards, type ListedRoutine } from "./upgrade-kept-step";

describe("the upgrade's kept-state rows: their places in the tables", () => {
  test("the old half's rows come just before the idle row, which stays last; the new half's after the eleven rows before them", () => {
    expect(FULL_STEPS.slice(-KEEP_STEPS.length - 1)).toEqual([...KEEP_STEPS, IDLE_STEP]);
    expect(UPGRADE_STEPS.slice(-UPGRADE_KEPT_STEPS.length)).toEqual([...UPGRADE_KEPT_STEPS]);
    expect(UPGRADE_STEPS.length as number).toBe(11 + UPGRADE_KEPT_STEPS.length);
    expect(UPGRADE_STEPS[10]).toBe("the daemon trusts the state the old build signed (plugin registry, device key)");
    for (const s of UPGRADE_KEPT_STEPS) expect(COPY_UPGRADE_STEPS as readonly string[]).not.toContain(s);
  });

  test("the old half's rows are state steps: a FAIL in one stays a FAIL on the old build", () => {
    for (const s of KEEP_STEPS) {
      expect(OLD_HALF_STATE_STEPS).toContain(s);
      expect(oldHalfRow({ name: s, status: "FAIL", detail: "x" }).status).toBe("FAIL");
    }
  });

  test("the old half's rows are the chain's (its home, after the idle row)", () => {
    for (const s of KEEP_STEPS) expect(unitOf(s)).toBe("chain");
    const chain = units().find((u) => u.id === "chain")!.rows;
    expect(chain.slice(-KEEP_STEPS.length)).toEqual([...KEEP_STEPS]);
  });
});

test("OpenSky's tools are the ones its server listed last; a listing that failed is none", () => {
  const failed = "[plugins] plugin MCP moss/opensky/opensky: its tools couldn't be listed: the plugin's MCP channel closed during the call; trying again in 5 s\n";
  expect(openSkyListed(failed)).toBeUndefined();
  expect(openSkyListed(`${failed}[plugins] plugin MCP moss/web/web: listed 2 tool(s): WebSearch, WebFetch\n`)).toBeUndefined();
  expect(openSkyListed(`${failed}[plugins] plugin MCP moss/opensky/opensky: listed 2 tool(s): js, js_reset (after 1 try)\n`)).toEqual(["js", "js_reset"]);
});

describe("the kept routine", () => {
  const kept = { id: "r1", name: "Kept over the upgrade", schedule: "every 2 min" };
  const listed = (over: Partial<ListedRoutine> = {}): ListedRoutine[] => [{ id: "r1", name: "Kept over the upgrade", state: "active", triggers: [{ type: "schedule", summary: "every 2 min" }], ...over }];

  test("unchanged: its name, its schedule and active", () => {
    expect(keptRoutineWrong(listed(), kept)).toBeUndefined();
  });

  test("each change is named", () => {
    expect(keptRoutineWrong([], kept)).toContain("doesn't list r1");
    expect(keptRoutineWrong(listed({ name: "Other" }), kept)).toContain("its name is \"Other\"");
    expect(keptRoutineWrong(listed({ state: "paused" }), kept)).toContain("paused, not active");
    expect(keptRoutineWrong(listed({ triggers: [{ type: "schedule", summary: "every 5 min" }] }), kept)).toContain("its schedule reads");
    expect(keptRoutineWrong(listed({ triggers: [] }), kept)).toContain("its schedule reads");
  });

  test("its tag is the fake's tag form, letters and digits only after the prefix", () => {
    expect(keptRoutineTag("ab-12")).toBe("ACCEPTANCE-TAG-KEPTAB12");
  });
});

describe("the memory note and the pairing's cards", () => {
  test("the note carries its nonce and characters outside ASCII", () => {
    const n = memoryNote("abc123");
    expect(n).toContain("memory-nonce abc123");
    expect(Buffer.byteLength(n)).toBeGreaterThan(n.length);
  });

  test("only a device's trust cards count as the pairing asking again", () => {
    expect(pairingCards([{ kind: "change", change: "device-add" }, { kind: "change", change: "device-revoke" }])).toEqual(["a device-add card", "a device-revoke card"]);
    expect(pairingCards([{ kind: "change", change: "computer-level" }, { kind: "plugin-ok" }, { kind: "tool" }])).toEqual([]);
  });
});

describe("the pairing row's gates", () => {
  test("a kept pairing with no link binary fails", () => {
    expect(keptPairGate({ peerKept: true, linkWhy: "no built link sidecar" })).toEqual({ status: "FAIL", detail: "the old half paired a peer but the new half has no link binary: no built link sidecar" });
  });

  test("an old half that made no pairing is not run, with or without a link binary", () => {
    expect(keptPairGate({ peerKept: false, peerMissing: "the old half's pairing row: BLOCKED: x" })).toEqual({ status: "BLOCKED", detail: "not run: the old half's pairing row: BLOCKED: x" });
    expect(keptPairGate({ peerKept: false, linkWhy: "none" })!.status).toBe("BLOCKED");
    expect(keptPairGate({ peerKept: true })).toBeUndefined();
  });

  test("an old build with no link seam is not run", () => {
    expect(linkSeamProblem("const linkBin = process.env.OTHER;")).toBe(NO_LINK_SEAM);
    expect(NO_LINK_SEAM.startsWith("not run: ")).toBe(true);
    expect(linkSeamProblem("MOSS_ACCEPTANCE_LINK_BIN MOSS_ACCEPTANCE_LINK_PORT MOSS_ACCEPTANCE_COMPUTER_NAME")).toBeUndefined();
  });

  test("this checkout's own acceptance daemon has the seam", () => {
    expect(linkSeamProblem(readFileSync(join(import.meta.dir, "daemon.ts"), "utf8"))).toBeUndefined();
  });
});
