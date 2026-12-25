// The dates the engine itself writes for a person or a bot: the day where the engine runs, one rule for all of them (packages/protocol/src/own-day.ts).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContextAssembler } from "../../src/agent/context";
import { SkillStore } from "../../src/agent/skills";
import { TrustStore } from "../../src/agent/trust";
import { terminalChangeWords } from "../../src/devices/terminal-changes";
import { ownDay } from "@waifucave/moss-protocol/own-day";

const was = process.env.TZ;
afterEach(() => { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; });

test("the line about a device paired from a terminal names the day it was here", () => {
  const at = Date.UTC(2026, 11, 24, 23, 30);
  process.env.TZ = "Europe/Berlin";
  expect(terminalChangeWords({ kind: "paired", at })).toBe("A device was paired from a terminal on 2026-12-25");
  process.env.TZ = "America/Los_Angeles";
  expect(terminalChangeWords({ kind: "paired", at })).toBe("A device was paired from a terminal on 2026-12-24");
});

test("an agent's own prompt says the day it is here (the memory dreamer's says the same: dreamer-e2e.test.ts)", () => {
  const home = mkdtempSync(join(tmpdir(), "own-day-"));
  const trust = new TrustStore(join(home, "trust.json"));
  const prompt = () => /Today's date is (\S+)\./.exec(new ContextAssembler({ mossHome: home, trust, skills: new SkillStore({ mossHome: home, trust }) }).assemble({ cwd: null }))?.[1];
  // Fourteen hours ahead and twelve behind: at every moment at least one of them is on another day than UTC.
  for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12"]) {
    process.env.TZ = zone;
    expect(prompt()).toBe(ownDay(Date.now(), zone));
  }
});
