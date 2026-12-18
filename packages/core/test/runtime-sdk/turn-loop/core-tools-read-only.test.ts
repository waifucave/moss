// A core tool marked `readOnly` is listed with `readOnlyHint: true`, which the runtime's scheduler reads to run its calls of one round
// together; an unmarked tool is listed without any annotation and stays serial.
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
