// How long a conversation's prompt cache lives, by its model's own maker (the SDK catalog's `promptCache` records), and
// which conversations ask for a longer life than the default. Owner: the core.
//
// A bot's own chat pauses for minutes at a time, so on Claude it asks for the hour, its instructions and its messages: a
// long chat isn't shortened after a few idle minutes, and an answer after a break starts at once. In money it comes out
// about even, since an hour's write costs 2x the input price and five minutes' 1.25x. Everything else has its maker's
// default: a coding session writes too much that is new for the hour to pay, a subagent doesn't pause, GPT keeps thirty
// minutes by itself, and on Kimi and Qwen the hour costs more than it saves.
import { promptCacheLifeOf, type PromptCacheLifeAnswer, type WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import { rowForTag } from "../runtime-sdk/provider-selection";

const HOUR_SECONDS = 3600;

/** `Options.promptCacheLife` for a bot's chat on this model, and for a copy of that chat (it reads the chat's own cache). Undefined: the maker's default. */
export function botChatCacheLife(model: string | undefined): { upToSeconds: number } | undefined {
  return isClaude(model === undefined ? undefined : rowForTag(model)) ? { upToSeconds: HOUR_SECONDS } : undefined;
}

/** How long a bot's chat on this model stays cached after its last use. `stated: false`: the maker says nothing, and the time is only a careful one. */
export function botChatCache(model: string | undefined, at: Date = new Date()): PromptCacheLifeAnswer {
  return promptCacheLifeOf(model === undefined ? undefined : rowForTag(model), { ...botChatCacheLife(model), at });
}

const isClaude = (row: WinterModelDescriptor | undefined): boolean => row !== undefined && /^claude-/.test(row.canonicalModelId);
