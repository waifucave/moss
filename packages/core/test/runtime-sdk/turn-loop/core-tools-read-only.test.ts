// A core tool marked `readOnly` is listed with `readOnlyHint: true`, which the runtime's scheduler reads to run its calls of one round
// together; an unmarked tool is listed without any annotation and stays serial. A core tool carrying a per-call
// answer (`concurrentWhen`, agent SDK 0.0.120's `concurrentCalls`) declares it on its server's config keyed by
// its own name: exactly `true` is concurrent, anything else, a throw, or the tool leaving the list is serial.
import { describe, expect, test } from "bun:test";
import { coreToolsServer, type CoreToolDef } from "../../../src/runtime-sdk/turn-loop/servers";
import { workshopToolDefs } from "../../../src/registry/workshop";
import { agentToolDefs } from "../../../src/agents/tools";
import { botToolDefs, type BotToolsDeps } from "../../../src/bots/tools";
import type { PluginWorkshop, WorkshopCaller } from "../../../src/registry/workshop";

const def = (name: string, readOnly?: boolean): CoreToolDef => ({
  name, description: name, inputSchema: { type: "object" }, ...(readOnly === undefined ? {} : { readOnly }),
  run: async () => ({ text: "ok", isError: false }),
});

const listed = (tools: readonly CoreToolDef[]) => {
  const instance = coreToolsServer(() => tools).instance as { listTools(): { name: string; annotations?: { readOnlyHint?: boolean } }[] };
  return Object.fromEntries(instance.listTools().map((t) => [t.name, t.annotations?.readOnlyHint]));
};

const concurrentOf = (tools: () => readonly CoreToolDef[]) => (coreToolsServer(tools) as { concurrentCalls?: Record<string, (input: unknown) => boolean> }).concurrentCalls;

describe("core tools: the read-only hint", () => {
  test("a marked tool is listed readOnlyHint: true; an unmarked one, or one marked false, has none", () => {
    expect(listed([def("A", true), def("B"), def("C", false)])).toEqual({ A: true, B: undefined, C: undefined });
  });

  test("the plugin workshop marks PluginValidate and PluginStatus, not PluginInstall", () => {
    const tools = workshopToolDefs({} as PluginWorkshop, {} as WorkshopCaller);
    expect(listed(tools)).toEqual({ PluginValidate: true, PluginInstall: undefined, PluginStatus: true });
  });

  test("ListAgents and AgentModels are marked; SendMessage, Agent and TaskStop are not", () => {
    const bot = botToolDefs({ host: {}, bots: { list: () => [] } } as unknown as BotToolsDeps, "s_1");
    expect(listed(bot)).toEqual({ SendMessage: undefined, ListAgents: true });
    const agents = agentToolDefs({} as never, {} as never);
    expect(listed(agents)).toEqual({ Agent: undefined, AgentModels: true, TaskStop: undefined });
  });
});

describe("core tools: the per-call concurrency answer (concurrentCalls)", () => {
  const withWhen = (name: string, concurrentWhen?: CoreToolDef["concurrentWhen"]): CoreToolDef => ({
    name, description: name, inputSchema: { type: "object" }, ...(concurrentWhen === undefined ? {} : { concurrentWhen }),
    run: async () => ({ text: "ok", isError: false }),
  });

  test("a tool carrying an answer declares it under its own name; a tool without one declares nothing", () => {
    const calls = concurrentOf(() => [withWhen("run_tool", (input) => (input as { yes?: unknown })?.yes === true), withWhen("Plain")]);
    expect(Object.keys(calls ?? {})).toEqual(["run_tool"]);
    expect(calls!.run_tool!({ yes: true })).toBe(true);
    expect(calls!.run_tool!({ yes: false })).toBe(false);
    expect(calls!.run_tool!(undefined)).toBe(false);
    expect(concurrentOf(() => [def("A", true), def("B")])).toBeUndefined();
  });

  test("an answer that throws, or answers anything but exactly true, is serial and never throws out", () => {
    const calls = concurrentOf(() => [
      withWhen("Boom", () => { throw new Error("cannot answer"); }),
      withWhen("Truthy", (() => 1) as unknown as CoreToolDef["concurrentWhen"]),
      withWhen("Later", () => undefined as unknown as boolean),
    ]);
    expect(calls!.Boom!({})).toBe(false);
    expect(calls!.Truthy!({})).toBe(false);
    expect(calls!.Later!({})).toBe(false);
  });

  test("a tool that has left the list since the server was built is serial", () => {
    let tools: readonly CoreToolDef[] = [withWhen("run_tool", () => true)];
    const calls = concurrentOf(() => tools);
    expect(calls!.run_tool!({})).toBe(true);
    tools = [withWhen("Plain")];
    expect(calls!.run_tool!({})).toBe(false);
  });

  test("carrying an answer lists no readOnlyHint: scheduling only, never read-only anywhere else", () => {
    expect(listed([withWhen("run_tool", () => true)])).toEqual({ run_tool: undefined });
  });
});
