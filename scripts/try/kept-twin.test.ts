// The kept test twin's accept/refuse decision (scripts/try/kept-twin.ts): the previous try's twin is taken for the upgrade pair only when it was
// built from the wanted commit and both its apps are signed by MOSS's team.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keptTwinDecision, readKeptTwin } from "./kept-twin";

const WANT = "0123456789abcdef0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba9876543210fedcba98";
const TEAM = "AB12CD34EF";
const teams = (code: string | undefined, moss: string | undefined) => ({ "MOSS Code.app": code, "MOSS.app": moss });

describe("the kept test twin", () => {
  test("built from the wanted commit and signed by MOSS's team in both apps: taken", () => {
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: `${WANT}\n`, teams: teams(TEAM, TEAM) }).take).toBe(true);
    // Only its first line counts.
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: `${WANT}\nanything after\n`, teams: teams(TEAM, TEAM) }).take).toBe(true);
  });

  test("built from another commit: refused, and the reason names both", () => {
    const d = keptTwinDecision(WANT, TEAM, { buildCommit: `${OTHER}\n`, teams: teams(TEAM, TEAM) });
    expect(d.take).toBe(false);
    expect(d.why).toContain(OTHER.slice(0, 12));
    expect(d.why).toContain(WANT.slice(0, 12));
  });

  test("another team, no team or a missing app, in either app: refused", () => {
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: WANT, teams: teams("ZZZZZZZZZZ", TEAM) })).toEqual({ take: false, why: `MOSS Code.app is signed by team ZZZZZZZZZZ, not MOSS's ${TEAM}` });
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: WANT, teams: teams(TEAM, "ZZZZZZZZZZ") }).take).toBe(false);
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: WANT, teams: teams(undefined, TEAM) }).take).toBe(false);
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: WANT, teams: teams(TEAM, undefined) }).take).toBe(false);
  });

  test("no BUILD-COMMIT, or an empty one: refused", () => {
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: undefined, teams: teams(TEAM, TEAM) })).toEqual({ take: false, why: "the kept folder has no BUILD-COMMIT" });
    expect(keptTwinDecision(WANT, TEAM, { buildCommit: "\n", teams: teams(TEAM, TEAM) }).take).toBe(false);
  });

  test("a folder with no apps and no BUILD-COMMIT reads as nothing, and is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-kept-twin-"));
    try {
      expect(readKeptTwin(dir)).toEqual({ buildCommit: undefined, teams: { "MOSS Code.app": undefined, "MOSS.app": undefined }, privateKeys: [] });
      writeFileSync(join(dir, "BUILD-COMMIT"), `${WANT}\n`);
      const facts = readKeptTwin(dir);
      expect(facts.buildCommit).toBe(`${WANT}\n`);
      expect(keptTwinDecision(WANT, TEAM, facts).take).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
