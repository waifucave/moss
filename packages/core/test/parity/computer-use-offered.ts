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

/** One call (`code`, by default `await apps.list()`, a native app) to the offered `script` tool of the computer_v2 server, through the capability's own handler over the daemon's real
 *  computer-use runtime (built as the daemon builds it for a temp home: no helper launch),. Bounded at 60 s. */
export async function callOffered(code = "await apps.list()"): Promise<{ answered: boolean; ms: number; text: string; isError: boolean }> {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { ApprovalBroker } = await import("../../src/agent/approvals");
  const { createComputerUseRuntime } = await import("../../src/computer-use/wiring");
  const { SessionHub } = await import("../../src/sessions/hub");
  const { SessionStore } = await import("../../src/sessions/store");
  const { loadSettings } = await import("../../src/settings");
  const { computerV2Capability } = await import("../../src/capabilities/computer-v2");
  const home = mkdtempSync(join(tmpdir(), "moss-parity-cu-"));
  const settingsPath = join(home, "settings.json");
  writeFileSync(settingsPath, JSON.stringify({ schemaVersion: 3, provider: { model: "codex-oauth/gpt-5.6-sol" } }));
  const live = loadSettings(settingsPath);
  const store = new SessionStore(home);
  const hub = new SessionHub(store);
  const runtime = createComputerUseRuntime({ home, profile: "dev", settings: () => live, settingsPath, approvals: new ApprovalBroker(), hub, store, launchAllowed: false });
  try {
    const sessionId = store.createSession("parity", { cwd: home, approvalPolicy: "ask", mode: "code" });
    const server = computerV2Capability({ ...SESSION, sessionId, cwd: home, roots: [home] }, { service: runtime.service });
    const inst = server.instance as WinterMcpServerInstance;
    const t0 = Date.now();
    const out = await Promise.race([
      inst.callTool("script", { code }).then((r) => ({ r }), (e: unknown) => ({ r: { content: [{ type: "text", text: String(e) }], isError: true } })),
      new Promise<{ r: undefined }>((res) => setTimeout(() => res({ r: undefined }), 60_000)),
    ]);
    const ms = Date.now() - t0;
    if (out.r === undefined) return { answered: false, ms, text: "", isError: true };
    const content = (out.r as { content?: { type: string; text?: string }[] }).content ?? [];
    const text = content.map((c) => c.text ?? "").join("").split(home).join("<home>").replace(/\s+/g, " ").slice(0, 200);
    return { answered: true, ms, text, isError: (out.r as { isError?: boolean }).isError === true };
  } finally {
    runtime.stop();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
}

/** The script each backend is reached by (computer-use/description.ts): none, MOSS's panel tabs (the default browser), the headless
 *  browser, the person's Chrome through the extension, a native app. */
export const BACKEND_CALLS: readonly { backend: string; code: string }[] = [
  { backend: "no backend", code: "return 1" },
  { backend: "panel tabs", code: "await browsers.open('about:blank')" },
  { backend: "headless browser", code: "await browsers.open('about:blank', { browser: 'headless' })" },
  { backend: "chrome extension", code: "await browsers.open('about:blank', { browser: 'chrome' })" },
  { backend: "native app", code: "await apps.list()" },
];
