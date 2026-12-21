// The visual answers section in a coding agent's instructions: a session the person opens from a desktop or phone carries it
// (the window draws OpenUI Lang blocks); one opened from the terminal, and a bot's agent, do not. The
// scripted agent has no system-prompt channel, so the instructions reach it as its first prompt's preamble, as they do
// for every ACP agent whose row names none.
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { CODE_ANSWERS_TEXT as VISUAL_ANSWERS_TEXT } from "../code-answers";
import { FakeSessionHost } from "../../contracts/fakes/session-host";
import { AcpAgentBackend } from "../backend";
import { bridgeMossParts } from "../bridge/handlers";
import { bridgeCommand } from "../bridge/main";
import { BridgeTokens } from "../bridge/tokens";
import { AgentManager, type AgentRequest } from "../manager";
import { FAKE_AGENT_PATH, fakeLaunch } from "../testing/harness";
import { serveMoss } from "../testing/moss-endpoint";
import { StallWatchdog } from "../watchdog";
import { readAgentRecord } from "../records";
import { agentMethods } from "../rpc";
import { closePair, LAPTOP, make as makePair, OTHER, type Pair } from "./pair";
import { fakeAdmissions, waitFor, World, type WorldOptions } from "./world";

setDefaultTimeout(60_000);

let world: World | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
  await closePair();
});
const make = (o: WorldOptions = {}) => (world = new World(o));
const DEVICE = "d".repeat(16);

/** Starts a session through the `agent.start` door as `caller`, and answers the text of the scripted agent's first prompt. */
async function firstPromptOf(w: World, caller: Caller, mayStart = false): Promise<{ session: string; text: string }> {
  const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => DEVICE, ...(mayStart ? { phoneMayStart: () => true } : {}) });
  const { session } = (await methods["agent.start"]!({ backend: "fake", computer: "Studio", root: "home/Studio/project1", prompt: "Fix it." }, { caller })) as { session: string };
  await waitFor(() => w.report("prompt").length >= 1, "the agent's first prompt");
  return { session, text: String(w.report("prompt")[0]!["text"]) };
}

describe("a coding agent's visual answers", () => {
  test("a session the person opens from MOSS's window carries the section after the essentials, before their words; its record keeps it", async () => {
    const w = make({ script: [[{ say: "Done." }]] });
    const { session, text } = await firstPromptOf(w, { kind: "user", client: "app" });
    expect(text).toContain("You are working with the user in MOSS");
    expect(text).toContain(VISUAL_ANSWERS_TEXT);
    expect(text.indexOf(VISUAL_ANSWERS_TEXT)).toBeGreaterThan(text.indexOf("You are working with the user in MOSS"));
    expect(text).toEndWith("Fix it.");
    expect(readAgentRecord(w.mossHome, session)?.visual).toBe(true);
  });

  test("both paired phone apps receive the coding catalogue and the terminal stays plain", async () => {
    for (const client of ["ios", "android", "cli"] as const) {
      const w = make({ script: [[{ say: "Done." }]] });
      const { session, text } = await firstPromptOf(w, { kind: "user", client, device: DEVICE }, client !== "cli");
      expect(text).toContain("You are working with the user in MOSS");
      expect(text.includes(VISUAL_ANSWERS_TEXT)).toBe(client !== "cli");
      expect(readAgentRecord(w.mossHome, session)?.visual).toBe(client === "cli" ? undefined : true);
      await w.close();
      world = undefined;
    }
  });

  test("a bot's background agent does not: its reply goes to the bot, not to a window", async () => {
    const w = make({ script: [[{ say: "Done." }]] });
    const r = await w.delegate();
    await waitFor(() => w.report("prompt").length >= 1, "the agent's first prompt");
    expect(String(w.report("prompt")[0]!["text"])).not.toContain(VISUAL_ANSWERS_TEXT);
    expect(readAgentRecord(w.mossHome, r.sessionId)?.visual).toBeUndefined();
  });

  test("an agent with a system-prompt channel (MOSS's own coding agent, Claude Code) gets it appended to its system prompt, not in the first message", async () => {
    const quirks = { ...WELL_BEHAVED_QUIRKS, mcp: { ...WELL_BEHAVED_QUIRKS.mcp, systemPromptChannel: "_meta.systemPrompt" as const } };
    const w = make({ quirks, script: [[{ say: "Done." }]] });
    const { text } = await firstPromptOf(w, { kind: "user", client: "app" });
    const meta = w.report("session")[0]!["meta"] as { systemPrompt?: { append?: string } } | null;
    expect(meta?.systemPrompt?.append).toContain(VISUAL_ANSWERS_TEXT);
    expect(text).toBe("Fix it.");
  });
});

// A window's start on another computer: the open there carries the flag, under the same rule as a local start.
const sectionOf = (w: World) => String(w.report("prompt")[0]?.["text"] ?? "");
const startOnLaptop = (p: Pair, caller: Caller, visual: boolean) =>
  p.a.manager.start({ caller: caller as unknown as AgentRequest["caller"], backend: "fake", root: "home/Laptop/project1", computer: "Laptop", title: "Fix it", prompt: "Fix it.", ...(visual ? { visual: true } : {}) });

describe("a coding agent's visual answers on another environment", () => {
  test("a session the person starts from MOSS's window on another environment carries the section there; its record here keeps it", async () => {
    const p = makePair({ b: { script: [[{ say: "Done." }]] } });
    const r = await startOnLaptop(p, { kind: "user", client: "app" }, true);
    await waitFor(() => p.b.report("prompt").length >= 1, "the agent's first prompt on Laptop");
    expect(sectionOf(p.b)).toContain(VISUAL_ANSWERS_TEXT);
    expect(readAgentRecord(p.a.mossHome, r.sessionId)?.visual).toBe(true);
  });

  test("a person's start without the flag, and a bot's agent, carry no section on the other environment", async () => {
    const p = makePair({ b: { script: [[{ say: "Done." }], [{ say: "Done." }]] } });
    const plain = await startOnLaptop(p, { kind: "user", client: "app" }, false);
    await waitFor(() => p.b.report("prompt").length >= 1, "the first prompt");
    expect(sectionOf(p.b)).not.toContain(VISUAL_ANSWERS_TEXT);
    expect(readAgentRecord(p.a.mossHome, plain.sessionId)?.visual).toBeUndefined();
    // A bot asks for it too: the rule is the person's own start only.
    const bots = await p.a.manager.start({ caller: { kind: "bot", bot: "alpha", session: "s_alpha", origin: "user" }, backend: "fake", root: "home/Laptop/project1", computer: "Laptop", title: "Bot", prompt: "Fix it.", visual: true });
    await waitFor(() => p.b.report("prompt").length >= 2, "the second prompt");
    expect(String(p.b.report("prompt")[1]!["text"])).not.toContain(VISUAL_ANSWERS_TEXT);
    expect(readAgentRecord(p.a.mossHome, bots.sessionId)?.visual).toBeUndefined();
  });

  /** An `agent.open` and first turn, sent over the link as another computer sends them. */
  async function openOverLink(p: Pair, extra: Record<string, unknown>) {
    p.fenceB.view = { scope: "acct_1", epoch: 4, holder: OTHER };
    const fence = p.fenceB.token();
    const other = await p.net.endpoint(OTHER).connect(LAPTOP);
    const id = "agent_overlinkvisual1";
    await other.request("agent.open", { id, backend: "fake", root: "home/Laptop/project1", paused: false, epoch: "other:1", fence, ...extra });
    await other.request("agent.turn", { id, turn: 1, origin: "user", paused: false, epoch: "other:1", fence, prompt: { text: "Fix it." } });
    await waitFor(() => p.b.report("prompt").length >= 1, "the first prompt on Laptop");
    return id;
  }

  test("an agent.open with a field this environment does not know still opens, the field ignored", async () => {
    const p = makePair({ b: { script: [[{ say: "Done." }]] } });
    const id = await openOverLink(p, { aFieldANewerVersionSends: { any: "thing" } });
    expect(p.b.manager.peerHosted(id)).toBeDefined();
    expect(sectionOf(p.b)).not.toContain(VISUAL_ANSWERS_TEXT);
  });

  test("an agent.open without the flag opens a session without it; with it, the section", async () => {
    const without = makePair({ b: { script: [[{ say: "Done." }]] } });
    await openOverLink(without, {});
    expect(sectionOf(without.b)).not.toContain(VISUAL_ANSWERS_TEXT);
    await closePair();
    const withIt = makePair({ b: { script: [[{ say: "Done." }]] } });
    await openOverLink(withIt, { visual: true });
    expect(sectionOf(withIt.b)).toContain(VISUAL_ANSWERS_TEXT);
  });
});

describe("a coding agent's visual answers across a reattach", () => {
  const channel = { ...WELL_BEHAVED_QUIRKS, mcp: { ...WELL_BEHAVED_QUIRKS.mcp, systemPromptChannel: "_meta.systemPrompt" as const } };
  const appended = (w: World, n: number) => (w.report("session")[n]?.["meta"] as { systemPrompt?: { append?: string } } | null)?.systemPrompt?.append ?? "";
  /** The instructions each start of the backend was given (a reattach's too: the fake agent does not echo them on a resume). */
  function instructionsOf(backend: AcpAgentBackend): string[] {
    const seen: string[] = [];
    const start = backend.start.bind(backend);
    backend.start = ((spec: Parameters<typeof start>[0]) => {
      seen.push(String((spec as { instructions?: string }).instructions ?? ""));
      return start(spec);
    }) as typeof backend.start;
    return seen;
  }

  test("a local session keeps it across a daemon restart: its record survives and the instructions at the reattach carry the section", async () => {
    const w = make({ script: [[{ say: "one" }], [{ say: "two" }]] });
    const { session } = await firstPromptOf(w, { kind: "user", client: "app" });
    await waitFor(() => w.report("session").length >= 1, "the session");
    const view = w.host.get(session)!;
    await w.manager.close();
    const host2 = new FakeSessionHost({ clock: w.clock, approvals: w.approvals });
    const tokens2 = new BridgeTokens();
    let m2!: AgentManager;
    const backend2 = new AcpAgentBackend({
      id: "fake", pluginId: "moss/agent-fake", quirks: fakeLaunch(WELL_BEHAVED_QUIRKS), clock: w.clock,
      command: { program: process.execPath, prefixArgs: [FAKE_AGENT_PATH, w.agent.config], acpArgs: ["acp"] }, wire: (id) => m2.wire(id),
      admissions: fakeAdmissions("protected"),
    });
    m2 = new AgentManager({
      home: w.mossHome, userHome: w.userHome, computer: "Studio", host: host2, approvals: w.approvals, tree: w.tree, fence: w.fence, backends: () => [backend2],
      tokens: tokens2, bridge: { ...bridgeCommand(), socketPath: w.endpoint.socketPath }, watchdog: new StallWatchdog({ clock: w.clock }), clock: w.clock,
      levelOf: () => w.level,
    });
    const starts = instructionsOf(backend2);
    w.endpoint.close();
    const ep2 = serveMoss(w.endpoint.socketPath, bridgeMossParts(tokens2, m2.bridgeHandlers()));
    try {
      expect(readAgentRecord(w.mossHome, session)?.visual).toBe(true);
      expect(m2.reattach({ ...view, status: "idle" })).toBe(true);
      await host2.sendUser(session, { text: "More.", device: DEVICE, sentAt: w.clock.now(), clientMessageId: "c_re" });
      await waitFor(() => w.report("session").length >= 2, "the agent started again");
      expect(w.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
      expect(starts).toHaveLength(1);
      expect(starts[0]).toContain(VISUAL_ANSWERS_TEXT);
    } finally {
      await m2.close();
      ep2.close();
    }
  });

  test("a remote session the person stopped and wrote to again opens there again with the flag", async () => {
    const p = makePair({ a: { durableHost: true }, b: { script: [[{ say: "one" }], [{ say: "two" }]] } });
    const starts = instructionsOf(p.b.backend);
    const r = await startOnLaptop(p, { kind: "user", client: "app" }, true);
    await waitFor(() => p.b.report("prompt").length >= 1, "the first prompt");
    expect(starts).toHaveLength(1);
    await p.a.manager.stop(r.sessionId);
    await waitFor(() => p.b.manager.peerHosted(r.sessionId) === undefined, "the agent stopped on Laptop");
    await p.a.host.sendUser(r.sessionId, { text: "Go on.", device: "dev-app", sentAt: p.a.clock.now(), clientMessageId: "c_one" });
    await waitFor(() => p.b.report("session").length >= 2, "the agent opened again on Laptop");
    expect(p.b.report("session").map((x) => x["how"])).toEqual(["new", "resume"]);
    expect(starts).toHaveLength(2);
    expect(starts.every((i) => i.includes(VISUAL_ANSWERS_TEXT))).toBe(true);
  });

  test("a session without the flag stays without it when it is written to later from the window", async () => {
    const w = make({ quirks: channel, script: [[{ say: "one" }], [{ say: "two" }]] });
    const { session } = await firstPromptOf(w, { kind: "user", client: "cli", device: DEVICE });
    await waitFor(() => w.report("session").length >= 1, "the session");
    await w.host.sendUser(session, { text: "More.", device: DEVICE, sentAt: w.clock.now(), clientMessageId: "c_two" });
    await waitFor(() => w.report("prompt").length >= 2, "the second prompt");
    expect(appended(w, 0)).not.toContain(VISUAL_ANSWERS_TEXT);
    expect(w.report("prompt").every((x) => !String(x["text"]).includes(VISUAL_ANSWERS_TEXT))).toBe(true);
    expect(readAgentRecord(w.mossHome, session)?.visual).toBeUndefined();
  });
});
