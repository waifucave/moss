// A bot's session on the local model, as its driver is told of it (`SmallSession`): the short prompt with the bot's own
// words and its memory's index, the few tools, and the last messages of the conversation when a runtime opens.
import { withoutBotReplies } from "../bots/basic-replies";
import { homedir } from "node:os";
import { readMemoryIndex } from "../bots/prompt";
import type { SmallSession } from "../runtime-sdk/turn-loop/driver";
import { attachPicture } from "./pictures";
import { earlierBlock, earlierMessages, fittedResult, RENEW_AT_TOKENS, SMALL_CORE_TOOLS, SMALL_TOOL_WORDS, SMALL_TOOLS, smallPrompt } from "./profile";

export function smallSession(o: { home: string; os: "macos" | "windows" | "linux"; records(sessionId: string): readonly { type: string }[] }): SmallSession {
  return {
    prompt: (ctx) => {
      const bot = ctx.current();
      const memory = readMemoryIndex(ctx.paths)?.text;
      return smallPrompt({
        name: typeof bot.name === "string" ? bot.name : bot.name.en,
        instructions: withoutBotReplies(bot.instructions),
        ...(memory === undefined ? {} : { memory }),
        userHome: homedir(), cwd: ctx.paths.root, os: o.os,
      });
    },
    tools: SMALL_TOOLS,
    toolWords: SMALL_TOOL_WORDS,
    coreTools: SMALL_CORE_TOOLS,
    picture: (n, path) => `[Image #${n}]: ${attachPicture(path)}`,
    earlier: (ctx) => {
      try { return earlierBlock(earlierMessages(o.records(ctx.sessionId))); } catch { return undefined; }
    },
    renewAt: RENEW_AT_TOKENS,
    fitted: fittedResult,
  };
}
