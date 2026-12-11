// Linux parity row: what the in-process agents say when their sandbox can't run on Linux. It says what to do, not
// that the sandbox is macOS-only.
import { describe, expect, test } from "bun:test";
import type { AgentDetection } from "../../../src/contracts/agent-backend";
import { notAvailableHere } from "../../../src/agents/sandbox/in-process";

describe.skipIf(process.platform !== "linux")("linux parity: the in-process agents' unavailable message", () => {
  test("with bubblewrap missing, it says to install bubblewrap and never calls the sandbox macOS-only", () => {
    // The third argument is the check's answer; today's function takes none and answers "macOS-only for now".
    const d = (notAvailableHere as unknown as (id: string, version: string | undefined, state: unknown) => AgentDetection)("moss", undefined, { ok: false, missing: true });
    console.log(`PARITY in-process-message: ${d.reason}`);
    expect(d.installed).toBe(false);
    expect(d.reason).toMatch(/install/i);
    expect(d.reason).toMatch(/bubblewrap/);
    expect(d.reason).not.toMatch(/macOS-only/);
  });
});
