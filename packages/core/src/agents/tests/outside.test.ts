import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { WELL_BEHAVED_QUIRKS } from "../../contracts/fakes/agent-backend";
import { DurableSessionHost } from "../../sessions/durable-host";
import { projectRecords } from "../../sessions/wire";
import { agentMethods } from "../rpc";
import { World, waitFor } from "./world";

const quirks = { ...WELL_BEHAVED_QUIRKS, sessions: { ...WELL_BEHAVED_QUIRKS.sessions, list: true } };
const app = { caller: { kind: "user", client: "app" } } as const;
const chunk = (sessionUpdate: string, messageId: string, text: string) => ({ sessionUpdate, messageId, content: { type: "text", text } });

test("ACP discovery, one adoption, text replay, bridge and continuation in the original conversation", async () => {
  const routes: string[] = [];
  const w = new World({ quirks, durableHost: true, shellMode: () => "attached",
    group: { routing: input => { routes.push(input.sessionId); return undefined; } }, script: [[{ mcp: { server: "$bridge", tool: "ListSessions", input: {} } }, { say: "continued" }]], askDuringReplay: true });
  try {
    const config = JSON.parse(readFileSync(w.agent.config, "utf8"));
    const row = { sessionId: "ses_external", cwd: w.project, title: "Budget", updatedAt: "2025-10-29T14:22:15Z" };
    config.outsidePages = {
      "": { sessions: [{ ...row, sessionId: "child", _meta: { "opencode/child-session": { parentID: row.sessionId } } },
        { ...row, cwd: w.mossHome, sessionId: "internal" }], nextCursor: "two" },
      two: { sessions: [row, row] },
    };
    config.replayUpdates = [chunk("user_message_chunk", "m1", "What did I say?"), chunk("agent_message_chunk", "m2", "Take "),
      chunk("agent_message_chunk", "m2", "notes."), { sessionUpdate: "tool_call", toolCallId: "old", title: "Earlier", kind: "read" }];
    writeFileSync(w.agent.config, JSON.stringify(config));
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: w.computer, localDevice: () => "d".repeat(16) });
    const list = async () => (await methods["agent.listOutside"]!({ backend: "fake" }, app) as { sessions: { token: string; folder: string; title: string; updatedAt?: number }[] }).sessions;
    const rows = await list();
    expect(rows).toEqual([{ token: expect.any(String), folder: "project1", title: "Budget", updatedAt: Date.parse(row.updatedAt) }]);
    expect(w.report("list").map(r => r.cursor)).toEqual(["", "two"]);
    // All agents at once: each row says whose it is, and one that can't be asked is named.
    const every = async () => methods["agent.listOutside"]!({}, app);
    expect(await every()).toEqual({ sessions: [{ ...rows[0], token: expect.any(String), backend: "fake" }] });
    const asks = w.backend.listExternal;
    w.backend.listExternal = async () => { throw new Error("it didn't start"); };
    expect(await every()).toEqual({ sessions: [], failed: ["fake"] });
    w.backend.listExternal = asks;
    expect(w.report("session")).toHaveLength(0);
    const open = async () => (await methods["agent.adoptOutside"]!({ token: rows[0]!.token }, app) as { session: string }).session;
    const [id, again] = await Promise.all([open(), open()]);
    expect(again).toBe(id);
    expect(routes).toContain(id);
    expect(await open()).toBe(id);
    expect(w.host.get(id)).toMatchObject({ kind: "coding", backend: "fake", root: "home/Studio/project1", title: "Budget", level: "automatic" });
    expect(w.report("session")).toMatchObject([{ how: "load", sessionId: "ses_external", cwd: w.project, servers: [expect.stringMatching(/^moss_/)] }]);
    expect(w.report("prompt")).toEqual([]);
    expect(w.report("replay-answer")[0]?.answer).toEqual({ outcome: "cancelled" });
    const events = projectRecords(w.host.history(id), { kind: "coding", sealed: true });
    expect(events.map(e => [e.type, e.text])).toEqual([["user_message", "What did I say?"], ["assistant_message", "Take notes."]]);
    expect(await list()).toEqual([]);
    await w.host.sendUser(id, { text: "Continue", clientMessageId: "follow", device: "d".repeat(16), sentAt: w.clock.now() });
    await waitFor(() => w.host.get(id)?.status === "idle" && w.report("prompt").length === 1 || undefined, "one live turn");
    expect(w.report("session")).toHaveLength(1);
    expect(w.report("mcp-result")).toHaveLength(1);
    expect(w.report("prompt")[0]?.text).toContain("Continue");
    expect(w.report("prompt")[0]?.text).not.toContain("What did I say?");
    await (w.host as unknown as DurableSessionHost).close();
    const restored = new DurableSessionHost({ home: w.mossHome, clock: w.clock, approvals: w.approvals });
    try {
      const history = projectRecords(restored.history(id), { kind: "coding", sealed: true });
      expect(history.filter(e => e.type === "user_message").map(e => e.text)).toEqual(["What did I say?", "Continue"]);
      expect(history.filter(e => e.text === "Take notes.")).toHaveLength(1);
      expect(restored.get(id)?.status).toBe("idle");
    } finally { await restored.close(); }
  } finally { await w.close(); }
}, 60000);

test("listing is opt-in and an unsandboxed program needs its normal start approval", async () => {
  const w = new World({ quirks, sandbox: "none", durableHost: true });
  try {
    const listing = w.manager.listOutside("fake");
    const card = await waitFor(() => w.approvals.cards()[0], "the program's approval");
    expect(w.report("list")).toEqual([]);
    expect(card.kind).toBe("change");
    w.clock.advance(24 * 60 * 60 * 1000);
    await expect(listing).rejects.toThrow();
    expect(w.report("list")).toEqual([]);
  } finally { await w.close(); }
}, 30000);

test("the adopted session's first live tool request is judged at the environment's level", async () => {
  const w = new World({ quirks, durableHost: true, level: "ask", script: [[{ tool: { kind: "execute", title: "build", rawInput: { command: "make" } } }, { say: "Done" }]] });
  try {
    const config = JSON.parse(readFileSync(w.agent.config, "utf8"));
    config.outsidePages = { "": { sessions: [{ sessionId: "ses_a", title: "Build", cwd: w.project }] } };
    writeFileSync(w.agent.config, JSON.stringify(config));
    const [item] = await w.manager.listOutside("fake");
    const id = await w.manager.adoptOutside(item!.token, "d".repeat(16));
    expect(w.host.get(id)?.level).toBe("ask");
    await w.host.sendUser(id, { text: "Build", clientMessageId: "build", device: "d".repeat(16), sentAt: w.clock.now() });
    const card = await waitFor(() => w.approvals.cards()[0], "the first action's normal permission card");
    expect(card).toMatchObject({ kind: "agent-permission", session: id });
    expect(w.report("answer")).toHaveLength(0);
    const optionId = card.options.find(o => o.kind === "approve")!.id;
    const frame = w.approvals.frameChannel(card.id)!;
    expect(await w.approvals.answer(card.id, { optionId, hash: card.hash, proof: { via: "sealed-frame", frame, input: "click", at: w.clock.now() } }, { role: "app" })).toBe("accepted");
    await waitFor(() => w.report("answer").length === 1, "the permission answer");
  } finally { await w.close(); }
}, 60000);
