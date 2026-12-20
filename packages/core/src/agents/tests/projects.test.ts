import { expect, test } from "bun:test";
import { SessionView } from "@waifucave/moss-protocol";
import { DurableSessionHost } from "../../sessions/durable-host";
import { agentMethods } from "../rpc";
import { World, waitFor } from "./world";

test("a project keeps ordinary coding sessions, their graph and reports across turns and restart", async () => {
  const w = new World({ durableHost: true, script: [[{ say: "Review complete." }], [{ say: "Checked again." }]] });
  try {
    const methods = agentMethods({ manager: w.manager, backends: () => [w.backend], computer: "Studio", localDevice: () => "a".repeat(32) });
    const { session } = await methods["agent.start"]!({
      projectName: "Store", computer: "Studio", root: "home/Studio/project1", backend: "fake", prompt: "Coordinate the review.",
    }, { caller: { kind: "user", client: "app" } }) as { session: string };
    const project = { id: session, name: "Store" };
    expect(SessionView.parse(w.host.get(session))).toMatchObject({ kind: "coding", project, title: "Store" });
    const bridge = w.manager.bridgeHandlers();
    const tools = await bridge.tools(session);
    expect(tools.tools.map((t) => t.name)).toEqual(["ProjectCreate", "ProjectList", "ProjectMessage", "ProjectStop"]);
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
    await waitFor(() => reports().length === 1, "the first report");
    expect(JSON.parse(await call("ProjectList", {}))).toMatchObject([{ member, status: "idle", report: { text: "Review complete." } }]);
    expect(w.host.history(member).find((r) => r.type === "input")).toMatchObject({ input: { from: "session", session, text: "Check changes." } });
    await call("ProjectMessage", { member, message: "Check again." });
    await waitFor(() => reports().length === 2, "the second report");
    expect(JSON.parse(await call("ProjectList", {}))).toMatchObject([{ member, report: { text: "Checked again." } }]);
    await call("ProjectStop", { member });
    expect(w.host.get(member)?.status).toBe("stopped");
    await call("ProjectMessage", { member, message: "Continue." });
    await waitFor(() => w.host.get(member)?.status === "idle", "the resumed member");
    const host = w.host as unknown as DurableSessionHost;
    await host.close();
    const restored = new DurableSessionHost({ home: w.mossHome, clock: w.clock, approvals: w.approvals });
    try {
      expect(restored.get(session)?.project).toEqual(project);
      expect(restored.get(member)).toMatchObject({ kind: "coding", project, startedBy: { kind: "session", session } });
    } finally { await restored.close(); }
  } finally { await w.close(); }
}, 60_000);
