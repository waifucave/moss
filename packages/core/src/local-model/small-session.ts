// A bot's session on the local model, as its driver is told of it (`SmallSession`): the short prompt with the bot's own
// words, its memory's index and the last messages of the conversation so far, and the few tools.
import { withoutBotReplies } from "../bots/basic-replies";
import { homedir } from "node:os";
import { readMemoryIndex } from "../bots/prompt";
import type { SmallSession } from "../runtime-sdk/turn-loop/driver";
import { attachPicture } from "./pictures";
import { earlierBlock, earlierMessages, fittedResult, inFewWords, RENEW_AT_TOKENS, SMALL_CORE_TOOLS, SMALL_TOOL_WORDS, SMALL_TOOLS, smallPrompt } from "./profile";

export function smallSession(o: { home: string; os: "macos" | "windows" | "linux"; records(sessionId: string): readonly { type: string }[] }): SmallSession {
  return {
    prompt: (ctx) => {
      const bot = ctx.current();
      const memory = readMemoryIndex(ctx.paths)?.text;
      let earlier: string | undefined;
      try { earlier = earlierBlock(earlierMessages(o.records(ctx.sessionId))); } catch { /* it begins without */ }
      return smallPrompt({
        name: typeof bot.name === "string" ? bot.name : bot.name.en,
        instructions: withoutBotReplies(bot.instructions),
        ...(memory === undefined ? {} : { memory }),
        ...(earlier === undefined ? {} : { earlier }),
        userHome: homedir(), cwd: ctx.paths.root, os: o.os,
      });
    },
    tools: SMALL_TOOLS,
    toolWords: SMALL_TOOL_WORDS,
    coreTools: SMALL_CORE_TOOLS,
    coreWords: inFewWords,
    picture: (n, path) => `[Image #${n}]: ${attachPicture(path)}`,
    renewAt: RENEW_AT_TOKENS,
    fitted: fittedResult,
  };
}
