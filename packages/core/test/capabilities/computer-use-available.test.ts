// Computer use is offered to a session only on a computer whose automation worker can start (the macOS sandbox): a Mac is offered
// `computer_v2` (or the legacy `computer`), Windows and Linux are offered neither.
import { describe, expect, test } from "bun:test";
import { buildCapabilitiesFor, type CapabilityDeps, type CapabilitySession } from "../../src/capabilities";
import { sandboxAvailable } from "../../src/agent/sandbox";
import { darwinTest } from "../helpers/darwin-only";

const SESSION: CapabilitySession = { sessionId: "s_cu_available", mode: "code", cwd: "/tmp", roots: ["/tmp"] };

function deps(): CapabilityDeps {
  const panel = { dispatch: () => ({ commandId: "c", settled: Promise.resolve({ kind: "timeout" as const, deadlineMs: 1 }) }), harnesses: () => [] };
  return {
    sessions: { models: [], sessions: { store: { list: () => [], lastEventTs: () => 0, transcriptPath: () => "" } } as never },
    computer: { computerUse: () => undefined },
    computerUseEnabled: () => true,
    browser: { browser: { tabs: () => ({ tabs: [], activeTabId: undefined }) as never, openTab: () => "t", ...panel } },
    office: { office: { ...panel, dirsOf: () => [] as never } },
    lsp: { lsp: () => undefined },
  };
}
const keys = (d: CapabilityDeps) => Object.keys(buildCapabilitiesFor(SESSION, d)).filter((k) => k.startsWith("moss__computer"));

describe("computer use is offered only where its worker can start", () => {
  test("on an environment without the macOS sandbox no computer-use server is built, legacy or not", () => {
    expect(keys({ ...deps(), computerUseAvailable: () => false })).toEqual([]);
    expect(keys({ ...deps(), computerUseAvailable: () => false, legacyComputer: () => true })).toEqual([]);
  });
  test("where it can start, computer_v2 is built, and the legacy tool with legacyComputer", () => {
    expect(keys({ ...deps(), computerUseAvailable: () => true })).toEqual(["moss__computer_v2"]);
    expect(keys({ ...deps(), computerUseAvailable: () => true, legacyComputer: () => true })).toEqual(["moss__computer"]);
  });
  test("a default session is offered computer_v2 exactly where the sandbox exists", () => {
    expect(keys(deps())).toEqual(sandboxAvailable() ? ["moss__computer_v2"] : []);
  });
  darwinTest("a default session on a Mac is offered computer_v2", () => {
    expect(keys(deps())).toEqual(["moss__computer_v2"]);
  });
});
