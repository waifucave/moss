// The script computer tool is offered only where its helper is present on this computer: a MOSS that ships no helper
// offers no computer tool in any mode, and one with a (fake) present helper offers it as before.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WinterMcpServerInstance } from "@waifucave/clover-agent-sdk";
import { buildCapabilitiesFor, capabilityServerName, type CapabilityDeps, type CapabilitySession } from "../../src/capabilities";
import { HelperClient } from "../../src/computer-use/helper-client";
import { FakeHelper } from "../computer-use/fake-helper";

const SESSION: CapabilitySession = { sessionId: "s_cv1", mode: "code", cwd: "/tmp", roots: ["/tmp"] };
const KEY = capabilityServerName("computer_v2");

function deps(present: (() => boolean) | undefined): CapabilityDeps {
  const panel = { dispatch: () => ({ commandId: "c", settled: Promise.resolve({ kind: "timeout" as const, deadlineMs: 1 }) }), harnesses: () => [] };
  return {
    sessions: { models: [], sessions: { store: { list: () => [], lastEventTs: () => 0, transcriptPath: () => "" } } as never },
    computer: { computerUse: () => undefined },
    computerUseEnabled: () => true,
    browser: { browser: { tabs: () => ({ tabs: [], activeTabId: undefined }) as never, openTab: () => "t", ...panel } },
    office: { office: { ...panel, dirsOf: () => [] as never } },
    lsp: { lsp: () => undefined },
    ...(present === undefined ? {} : { computerV2Present: present }),
  };
}

const toolsOf = (mode: CapabilitySession["mode"], d: CapabilityDeps): string[] => {
  const server = buildCapabilitiesFor({ ...SESSION, mode }, d)[KEY];
  return server === undefined ? [] : (server.instance as WinterMcpServerInstance).listTools().map((t) => t.name);
};

describe("the computer tool is offered only with its helper", () => {
  test("no helper: not offered in code, dispatch or chat", () => {
    for (const mode of ["code", "dispatch", "chat"] as const) {
      expect(buildCapabilitiesFor({ ...SESSION, mode }, deps(() => false))[KEY]).toBeUndefined();
      expect(toolsOf(mode, deps(() => false))).toEqual([]);
    }
  });

  test("a present helper: offered in code and dispatch (as before), advertised nothing in chat", () => {
    expect(toolsOf("code", deps(() => true))).toEqual(["script"]);
    expect(toolsOf("dispatch", deps(() => true))).toEqual(["script"]);
    expect(toolsOf("chat", deps(() => true))).toEqual([]);
  });

  test("a harness that does not say keeps the old behaviour (offered)", () => {
    expect(toolsOf("code", deps(undefined))).toEqual(["script"]);
  });

  test("HelperClient.present follows the launcher's installed check, never launches, and is true while connected", async () => {
    const fake = new FakeHelper();
    const client = new HelperClient({ home: mkdtempSync(join(tmpdir(), "moss-cv1-")), profile: "dist", launchAllowed: false, transport: fake.transport, launcher: fake.launcher, verifier: fake.verifier, log: () => {} });
    expect(client.present()).toBe(true);
    fake.installed = false;
    expect(client.present()).toBe(false);
    expect(fake.launched).toEqual([]);
    client.close();
  });
});
