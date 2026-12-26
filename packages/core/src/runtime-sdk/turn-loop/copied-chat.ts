// A routine's run that begins as a copy of its bot's conversation (spec §7). Its first request is the conversation's own next one, to the letter, up to the
// routine's words at the very end: the same instructions, tools in their order, model, effort and messages. So it reads the conversation out of the cache the
// conversation left, and leaves it warm for the report that comes back. What makes it a routine's run is therefore never a tool that is missing or a changed
// instruction: it is said after the conversation, and what a run may not do is refused when it is called.
import type { CoreToolDef } from "./servers";

/** The conversation as its own runtime has it open: what a copy of it begins with. */
export interface CopiedChat {
  /** The runtime's saved session of it. */
  from: string;
  prompt: string;
  /** What the prompt said of the MCP servers (`mcpFingerprint`). */
  mcp: ReadonlyMap<string, string>;
  /** The bot talks by its messaging tools there, and its calls are a script's. */
  ownThread: boolean;
  exec: boolean;
  /** Its commands run without a sandbox (`fence/open-level.ts`): its tools and its instructions say so. */
  open: boolean;
}

const REPORT = "Your last message here is the report, and the only thing your conversation gets: write there, in full, what you wanted to say, beginning with REPORT:. You read it in the conversation, and tell the person there.";
const NOBODY = `Not sent, and nobody has read it: this is a routine's run beside your conversation, and nothing goes out to the person from here. ${REPORT}`;
/** What a copy has like its conversation, and may not use. */
export const NOT_IN_A_RUN: Readonly<Record<string, string>> = {
  MessagePerson: NOBODY, EditMessage: NOBODY, ReactToMessage: NOBODY,
  Suggest: `Not proposed: this is a routine's run beside your conversation, and the person isn't here. ${REPORT}`,
  AskUserQuestion: `Not asked: this is a routine's run beside your conversation, and nobody is here to answer. ${REPORT}`,
};

/** A tool of a copy: one a run may not use says so when it is called. */
export const inARun = (t: CoreToolDef): CoreToolDef => (Object.hasOwn(NOT_IN_A_RUN, t.name) ? { ...t, run: async () => ({ text: NOT_IN_A_RUN[t.name]!, isError: true }) } : t);

/** What a run that is a copy is told, after the conversation and before the routine's words. */
export const copyWords = (name: string): string => [
  `[This is a run of your routine ${JSON.stringify(name)}. You are a copy of yourself as you are at this moment: everything above is your conversation with the person, so you know what it says, and`,
  "nothing you do from here on is seen there. The person isn't here and reads nothing of this: no message and no question goes out. Don't go on with what was being talked about; do what the routine",
  "says, and end with your report, short and complete. That last text is all that reaches your conversation, where you decide what to tell them.]",
].join(" ");
/** What a run is told that was to know the conversation, where this environment doesn't have it. */
export const NO_CHAT_HERE = "[This run was to know your conversation with the person, but this environment doesn't have it. Do what the routine's instructions alone let you do, and say in your report what you would have needed.]";
