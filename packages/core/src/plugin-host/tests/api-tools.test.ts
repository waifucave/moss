// `tools.currentCaller` through the router: a host half serving a tool call is told its session, kind and bot; the same call made
// outside a tool call (a handler, a timer), as the plugin, or from a component is refused; no capability is needed.
import { describe, expect, test } from "bun:test";
import { API_CALLS } from "@waifucave/moss-plugin-sdk";
import { toolsApi } from "../api/tools";
import { createApiRouter } from "../api/router";

const record = { id: "luna", enabled: true, state: "running", granted: [] } as never;
const router = createApiRouter({ registry: { get: () => record }, handlers: [toolsApi()] });
const call = (o: Record<string, unknown>) => router({ pluginId: "luna", process: "shared", path: "tools.currentCaller", args: [], caller: { kind: "plugin", pluginId: "luna" }, ...o } as never);
const say = (p: Promise<unknown>) => p.then(() => "served", (e: Error) => e.message);

describe("tools.currentCaller", () => {
  test("a host half in a tool call is told the session, its kind and its bot, with no capability", async () => {
    expect(API_CALLS["tools.currentCaller"]).toEqual({ where: "host" });
    const invocation = { id: "i1", server: "scene", tool: "scene_read" };
    expect(await call({ caller: { kind: "session", sessionId: "s_1", sessionKind: "coding" }, invocation })).toEqual({ sessionId: "s_1", sessionKind: "coding" });
    expect(await call({ caller: { kind: "session", sessionId: "s_2", sessionKind: "bot", bot: "bots/mia" }, invocation })).toEqual({ sessionId: "s_2", sessionKind: "bot", bot: "bots/mia" });
    expect(await call({ process: "own", caller: { kind: "session", sessionId: "s_1", sessionKind: "agent" }, invocation })).toMatchObject({ sessionKind: "agent" });
  });

  test("the id stays fixed and the display name is the one at the time of each call", async () => {
    let name: string | { en: string } | undefined = { en: "MOSS" };
    const route = createApiRouter({ registry: { get: () => record }, handlers: [toolsApi(id => id === "alpha" ? name : undefined)] });
    const read = () => route({
      pluginId: "luna", process: "shared", path: "tools.currentCaller", args: [],
      caller: { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "alpha" },
      invocation: { id: "i1", server: "scene", tool: "scene_read" },
    } as never);
    const first = await read();
    name = "Reviewer";
    expect(await read()).toEqual({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName: "Reviewer" });
    expect(first).toEqual({ sessionId: "s1", sessionKind: "bot", bot: "alpha", botName: "MOSS" });
    name = undefined;
    expect(await read()).toEqual({ sessionId: "s1", sessionKind: "bot", bot: "alpha" });
  });

  test("outside a tool call it is refused: acting as the plugin, a session's handler that is no tool call, a peer or the core", async () => {
    expect(await say(call({}))).toBe("not serving a tool call");
    expect(await say(call({ caller: { kind: "session", sessionId: "s_1", sessionKind: "coding" } }))).toBe("not serving a tool call");
    expect(await say(call({ caller: { kind: "session", sessionId: "s_1", sessionKind: "coding" }, invocation: { id: "i2" } }))).toBe("not serving a tool call");
    expect(await say(call({ caller: { kind: "core" }, invocation: { id: "i3", server: "scene", tool: "t" } }))).toBe("not serving a tool call");
  });

  test("a component can't call it", async () => {
    const err = await say(call({ process: "ui", caller: { kind: "session", sessionId: "s_1", sessionKind: "coding" }, invocation: { id: "i4", server: "scene", tool: "t" } }));
    expect(err).toContain("tools.currentCaller");
    expect(err).not.toBe("served");
  });
});
