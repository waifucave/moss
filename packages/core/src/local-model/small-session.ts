// A bot's session on the local model, as its driver is told of it (`SmallSession`): the short prompt with the bot's own
// words and its memory's index, the few tools, and the last messages of the conversation when a runtime opens.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SmallSession } from "../runtime-sdk/turn-loop/driver";
import { earlierBlock, earlierMessages, fittedResult, RENEW_AT_TOKENS, SMALL_CORE_TOOLS, SMALL_TOOL_WORDS, SMALL_TOOLS, smallPrompt } from "./profile";

export function smallSession(o: { home: string; os: "macos" | "windows" | "linux"; records(sessionId: string): readonly { type: string }[] }): SmallSession {
  const memoryOf = (folder: string): string | undefined => {
    try { return readFileSync(join(folder, "MEMORY.md"), "utf8"); } catch { return undefined; }
  };
  return {
    prompt: (ctx) => {
      const bot = ctx.current();
      const memory = memoryOf(ctx.paths.memory);
      return smallPrompt({
        name: typeof bot.name === "string" ? bot.name : bot.name.en,
        instructions: bot.instructions,
        ...(memory === undefined ? {} : { memory }),
        userHome: homedir(), cwd: ctx.paths.root, os: o.os,
      });
    },
    tools: SMALL_TOOLS,
    toolWords: SMALL_TOOL_WORDS,
    coreTools: SMALL_CORE_TOOLS,
    earlier: (ctx) => {
      try { return earlierBlock(earlierMessages(o.records(ctx.sessionId))); } catch { return undefined; }
    },
    renewAt: RENEW_AT_TOKENS,
    fitted: fittedResult,
  };
}
