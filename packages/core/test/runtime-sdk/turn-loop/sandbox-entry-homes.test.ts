// A bot's runtime reopens when its sandbox changes; when only the scratch entries' home/ literals moved (another session
// of this MOSS came or went), the change is told apart, so a reopen can wait for the runtime's background work.
import { describe, expect, test } from "bun:test";
import { canonicalSandbox, sandboxChangeSummary, sandboxLessEntryHomes } from "../../../src/runtime-sdk/turn-loop/driver";

const base = { enabled: true, filesystem: { allowWrite: ["/h/.moss/scratch/alpha"], denyWrite: ["/h/.moss/secrets.key", "/h/.moss/scratch/alpha/home", "/other/.moss/scratch/*/home"], denyRead: ["/h/.moss/credentials"] } };

describe("the scratch entries' home/ literals in a bot's sandbox", () => {
  test("a botless session's or a bot's home/ literal coming or going leaves the rest the same", () => {
    const more = { ...base, filesystem: { ...base.filesystem, denyWrite: [...base.filesystem.denyWrite, "/h/.moss/scratch/_/s_new/home", "/h/.moss/scratch/beta/home"] } };
    expect(canonicalSandbox(more)).not.toBe(canonicalSandbox(base));
    expect(sandboxLessEntryHomes(more)).toBe(sandboxLessEntryHomes(base));
  });

  test("any other change still differs: another deny, a pattern, a write root", () => {
    for (const fs of [
      { ...base.filesystem, denyWrite: [...base.filesystem.denyWrite, "/h/.moss/plugins"] },
      { ...base.filesystem, denyWrite: [...base.filesystem.denyWrite, "/h/.moss/scratch/*/home"] },
      { ...base.filesystem, allowWrite: ["/h/.moss/scratch/alpha", "/h"] },
    ]) expect(sandboxLessEntryHomes({ ...base, filesystem: fs })).not.toBe(sandboxLessEntryHomes(base));
  });

  test("the log's summary names what a list gained and lost", () => {
    const more = { ...base, filesystem: { ...base.filesystem, denyWrite: [...base.filesystem.denyWrite, "/h/.moss/scratch/_/s_new/home"] } };
    expect(sandboxChangeSummary(JSON.stringify(base), more)).toBe("denyWrite +/h/.moss/scratch/_/s_new/home -");
    expect(sandboxChangeSummary(JSON.stringify(base), base)).toBe("no difference seen");
  });
});
