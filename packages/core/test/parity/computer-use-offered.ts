// Shared by lead L13's rows "a bot on this computer is offered no computer-use tool it cannot start" (parity/windows and parity/linux):
// the capability servers a code or dispatch session is built with when no setting says anything about computer use (the daemon's
// default: `settings.computerUse.enabled` unset reads as on), and what a call to a computer-use tool answers.
import type { WinterMcpServerInstance } from "@waifucave/clover-agent-sdk";
import { buildCapabilitiesFor, type CapabilityDeps, type CapabilityServerRecord, type CapabilitySession } from "../../src/capabilities";
import { computerUseEnabledFrom } from "../../src/settings";

const SESSION: CapabilitySession = { sessionId: "s_parity_cu", mode: "code", cwd: ".", roots: ["."] };

function deps(): CapabilityDeps {
  const panel = { dispatch: () => ({ commandId: "c", settled: Promise.resolve({ kind: "timeout" as const, deadlineMs: 1 }) }), harnesses: () => [] };
  return {
    sessions: { models: [], sessions: { store: { list: () => [], lastEventTs: () => 0, transcriptPath: () => "" } } as never },
    computer: { computerUse: () => undefined },
    // The daemon's own default (daemon.ts): the setting absent reads as on.
    computerUseEnabled: () => computerUseEnabledFrom({} as never),
    browser: { browser: { tabs: () => ({ tabs: [], activeTabId: undefined }) as never, openTab: () => "t", ...panel } },
    office: { office: { ...panel, dirsOf: () => [] as never } },
    lsp: { lsp: () => undefined },
  };
}

/** Every tool a default session is built with, by `<server>/<tool>`, for each mode a bot or a coding session can run in. */
export function defaultToolList(): { all: string[]; computerUse: string[] } {
  const all: string[] = [];
  for (const mode of ["code", "dispatch", "chat"] as const) {
    const record: CapabilityServerRecord = buildCapabilitiesFor({ ...SESSION, mode }, deps());
    for (const [name, server] of Object.entries(record)) {
      for (const t of (server.instance as WinterMcpServerInstance).listTools()) all.push(`${mode}:${name}/${t.name}`);
    }
  }
  return { all, computerUse: all.filter((n) => /computer/i.test(n)) };
}
