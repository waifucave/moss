import { expect, test } from "bun:test";
import { SessionView } from "@waifucave/moss-protocol";
import { DurableSessionHost } from "../../sessions/durable-host";
import { agentMethods } from "../rpc";
import { World, waitFor } from "./world";

test("a project keeps ordinary coding sessions, their graph and reports across turns and restart", async () => {
  const detailed = "Checked again. " + "Ready for review. ".repeat(45).trim();
  // Each fake process reads the same script. The lead has an initial turn plus one for
  // each report (including the stop). An empty scripted turn would release its bridge.
  const w = new World({ durableHost: true, script: [
    [{ say: "Review complete." }], [{ say: detailed }], [{ say: "Checked." }],
    [{ say: "Acknowledged." }], [{ say: "All told." }], [{ say: "Stopped." }], [{ say: "Resumed." }],
  ] });
  try {
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const { session } = await methods["agent.start"]!({
      projectName: "Store", computer: "Studio", root: "home/Studio/project1", backend: "fake", prompt: "Coordinate the review.",
    }, { caller: { kind: "user", client: "app" } }) as { session: string };
    const project = { id: session, name: "Store" };
    expect(SessionView.parse(w.host.get(session))).toMatchObject({ kind: "coding", project, title: "Store" });
    const bridge = w.manager.bridgeHandlers();
    const tools = await bridge.tools(session);
    expect(tools.tools.map((t) => t.name)).toEqual(["ProjectCreate", "ProjectList", "ProjectMessage", "ProjectStop", "ProjectRelease"]);
    expect(tools.instructions).toContain("Never implement changes or merge yourself");
    await waitFor(() => w.host.get(session)?.status === "idle", "the lead's first turn");
    const call = async (tool: string, input: unknown) => {
      const r = await bridge.call(session, { callId: tool, tool, input });
      const text = (r.content[0] as { text: string }).text;
      if (r.isError) throw new Error(text);
      return text;
    };
    const { member } = JSON.parse(await call("ProjectCreate", { role: "Reviewer", brief: "Check changes." }));
    expect(w.host.get(member)).toMatchObject({ kind: "coding", project, title: "Reviewer", startedBy: { kind: "session", session } });
    expect(w.host.get(member)?.parent).toBeUndefined();
    expect((await bridge.tools(member)).tools.map((t) => t.name)).toContain("SendMessage");
    const reports = () => w.host.history(session).filter((r) => r.type === "input" && r.input.from === "task-notification");
    const received = async (count: number) => {
      await waitFor(() => reports().length === count && w.host.get(session)?.status === "idle", `the lead to answer report ${count}`);
      expect(w.host.get(session)?.failure).toBeUndefined();
    };
    await received(1);
    expect(JSON.parse(await call("ProjectList", {}))).toMatchObject([{ member, status: "idle", report: { text: "Review complete." } }]);
    expect(w.host.history(member).find((r) => r.type === "input")).toMatchObject({ input: { from: "session", session, text: "Check changes." } });
    await call("ProjectMessage", { member, message: "Check again." });
    await received(2);
    expect(JSON.parse(await call("ProjectList", {}))).toMatchObject([{ member, report: { truncated: true, text: detailed.slice(0, 500) } }]);
    expect(JSON.parse(await call("ProjectList", { member }))).toMatchObject([{ member, report: { text: detailed } }]);
    await w.manager.setLevel(member, "ask");
    expect(w.host.get(member)?.level).toBe("ask");
    expect(w.host.get(session)?.level).toBe("automatic");
    await w.host.sendUser(member, { text: "One more thing.", device: "a".repeat(32), clientMessageId: "direct", sentAt: w.clock.now() });
    await received(3);
    expect(w.host.history(member).some((r) => r.type === "input" && r.input.from === "user" && r.input.text === "One more thing.")).toBe(true);
    // Without a member it is for all of them.
    expect(JSON.parse(await call("ProjectMessage", { message: "Everyone." }))).toMatchObject([{ member }]);
    await received(4);
    expect(await call("ProjectStop", { member })).toBe("Stopped.");
    expect(w.host.get(member)?.status).toBe("stopped");
    await received(5);
    expect(await call("ProjectStop", { member })).toBe("It had already ended, so there was nothing to stop.");
    await expect(call("ProjectList", { member: "agent_nope" })).rejects.toThrow("Choose a member of this project.");
    await call("ProjectMessage", { member, message: "Continue." });
    await received(6);
    expect(w.host.get(member)?.status).toBe("idle");
    const host = w.host as unknown as DurableSessionHost;
    await host.close();
    const restored = new DurableSessionHost({ home: w.mossHome, clock: w.clock, approvals: w.approvals });
    try {
      expect(restored.get(session)?.project).toEqual(project);
      expect(restored.projectReport(session, member)).toMatchObject({ reason: "end_turn", text: "Review complete." });
      expect(restored.get(member)).toMatchObject({ kind: "coding", project, startedBy: { kind: "session", session } });
    } finally { await restored.close(); }
  } finally { await w.close(); }
}, 60_000);

test("Finish project stops just the idle lead, preserving ordinary sessions and direct messages", async () => {
  const w = new World({ durableHost: true, script: [[{ say: "Ready." }], [{ say: "All checked." }]] });
  try {
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const app = { caller: { kind: "user", client: "app" } } as const;
    const { session } = await methods["agent.start"]!({
      projectName: "Store", computer: "Studio", root: "home/Studio/project1", backend: "fake", prompt: "Coordinate",
    }, app) as { session: string };
    await waitFor(() => w.host.get(session)?.status === "idle", "the first answer");
    const { sessionId } = await w.manager.start({
      caller: { kind: "project", session }, backend: "fake", root: "home/Studio/project1", title: "Catalog", prompt: "Check",
    });
    await waitFor(() => w.host.history(session).some((r) => r.type === "input" && r.input.from === "task-notification") && w.host.get(session)?.status === "idle", "the summary");
    expect(await methods["agent.finishProject"]!({ session }, app)).toEqual({ ok: true });
    expect(w.host.get(session)?.status).toBe("stopped");
    expect(w.host.get(session)?.project).toBeUndefined();
    expect(w.host.get(sessionId)?.project).toBeUndefined();
    await w.host.sendUser(sessionId, { device: "studio", clientMessageId: "direct", sentAt: w.clock.now(), text: "Check again" });
    await waitFor(() => w.host.history(sessionId).some((r) => r.type === "turn_ended" && r.end.text === "All checked."), "the independent turn");
    expect(w.host.history(sessionId).some((r) => r.type === "turn_ended" && r.end.text === "All checked.")).toBe(true);
    expect(w.host.history(session).filter((r) => r.type === "input" && r.input.from === "task-notification")).toHaveLength(1);
  } finally { await w.close(); }
}, 60_000);
