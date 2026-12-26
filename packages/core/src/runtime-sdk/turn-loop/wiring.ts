// The core tools a bot's session gets (spec §6.7), put together for the bot driver: lane D's `SendMessage` and
// `ListAgents` (`BotSide.tools`, one `ListAgents` with lane K's agent rows) and lane K's `Agent` and `TaskStop`
// (`agentToolDefs`, the calling bot's session bound as the caller, with the turn's origin read at each call).
// `Glossary` is the driver's own. Owner: lane A.
//
// The daemon (lanes C and D) builds the driver factory with these and lane J's node:
//   botDriverFactory({ home, spawn: embeddedHost.spawn, canUseTool, registry, hooks: pluginHooks({ registry, host }),
//     coreTools: botCoreTools({ side, agents: { manager } }),
//     mcp: { servers, runner: node.mcp }, holds: node.holds, terminals: node.terminals,
//     computers, epoch: () => main.epoch(), provider })
import type { Level } from "@waifucave/moss-protocol";
import { agentToolDefs, type AgentToolOptions } from "../../agents/tools";
import type { AgentManager } from "../../agents/manager";
import type { BotSessionContext } from "../../bots/service";
import type { BotDriverDeps } from "./driver";
import type { CoreToolDef } from "./servers";

export interface BotCoreToolsOptions {
  /** Lane D's bot side: `SendMessage` and `ListAgents` for one session. */
  side: { tools(sessionId: string): readonly CoreToolDef[]; /** `BotService.stopFork`, for TaskStop: a task the bot gave to a copy of itself. */ stopFork?(sessionId: string, id: string): Promise<boolean> };
  /** A background task of the session's that `TaskStop` stops by its id when no agent has it: a command the person
   *  allowed that MOSS runs in the background (bots/deferred-commands.ts), and on Windows the core's background commands
   *  (`stopWindowsBackground`, lane WS7). Null: none has that id. */
  stopTask?: (ctx: BotSessionContext, id: string) => Promise<{ text: string; isError: boolean } | null>;
  /** What `stopTask` reaches, for TaskStop's description (`AgentToolOptions.stopReaches`). */
  stopReaches?: "background" | "approved";
  /** Lane K's agents: `Agent` and `TaskStop`. */
  agents?: {
    /** The manager, or a getter for one that comes up with the bot side (none yet: no Agent tool). */
    manager: AgentManager | (() => AgentManager | undefined);
    backends?: () => string[];
    /** A side thread's raised level, from its routine (§7). */
    levelOf?: (ctx: BotSessionContext) => Level | undefined;
    /** Plugins' agent definitions, by Glossary's name (`agentDefinitionOf`). */
    definition?: AgentToolOptions["definition"];
    /** What an agent backend offers to start with (`agent.options`), for `Agent`'s model check and `AgentModels`. */
    modelsOf?: AgentToolOptions["modelsOf"];
    /** How each start that was allowed ended (`AgentStarts.settled`), for the session that made it. */
    settled?: (ctx: BotSessionContext, ...end: Parameters<NonNullable<AgentToolOptions["settled"]>>) => void;
    /** Whether a start's own card named the key it uses (`AgentStarts.keyShown`). */
    keyShown?: (ctx: BotSessionContext, start: Parameters<NonNullable<AgentToolOptions["keyShown"]>>[0]) => boolean;
    /** A start's session is open (`AgentStarts.opened`). */
    opened?: (ctx: BotSessionContext) => void;
  };
}

export function botCoreTools(o: BotCoreToolsOptions): NonNullable<BotDriverDeps["coreTools"]> {
  return (ctx, origin) => {
    const tools: CoreToolDef[] = [...o.side.tools(ctx.sessionId)];
    const manager = o.agents === undefined ? undefined : typeof o.agents.manager === "function" ? o.agents.manager() : o.agents.manager;
    if (o.agents !== undefined && manager !== undefined) {
      const level = o.agents.levelOf?.(ctx);
      tools.push(...agentToolDefs(manager, {
        bot: ctx.botId, session: ctx.sessionId, origin: origin() ?? "bot", ...(level === undefined ? {} : { level }),
      }, {
        ...(o.agents.backends === undefined ? {} : { backends: o.agents.backends }),
        ...(o.agents.definition === undefined ? {} : { definition: o.agents.definition }),
        ...(o.agents.modelsOf === undefined ? {} : { modelsOf: o.agents.modelsOf }),
        ...(o.agents.settled === undefined ? {} : { settled: (start, end) => o.agents!.settled!(ctx, start, end) }),
        ...(o.agents.keyShown === undefined ? {} : { keyShown: (start) => o.agents!.keyShown!(ctx, start) }),
        ...(o.agents.opened === undefined ? {} : { opened: () => o.agents!.opened!(ctx) }),
        botModel: () => ctx.current().model,
        ...(o.stopTask === undefined ? {} : {
          stopRuntimeTask: async (id: string) => (await o.side.stopFork?.(ctx.sessionId, id) === true ? { text: `Stopped ${id}.`, isError: false } : await o.stopTask!(ctx, id)) ?? { text: `TaskStop: none of your background agents or commands has the id ${id}`, isError: true },
          ...(o.stopReaches === undefined ? {} : { stopReaches: o.stopReaches }),
        }),
        // Lane D's provider check: an agent on a provider the user didn't choose or allow for the bot asks first.
        ...(ctx.providerCheck === undefined ? {} : { checkModel: (model: string) => ctx.providerCheck!(model, origin()) }),
      }));
    }
    return tools;
  };
}
