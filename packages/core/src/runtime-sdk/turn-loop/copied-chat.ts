// A session that begins as a copy of its bot's conversation (spec §6.4, §7): a run of a routine, or a task the bot gave to a copy of itself with `Fork`. Its first
// request is the conversation's own next one, to the letter, up to the words at the very end: the same instructions, tools in their order, model, effort and
// messages. So it reads the conversation out of the cache the conversation left, and leaves it warm for the report that comes back. What makes it a run or a task
// is therefore never a tool that is missing or a changed instruction: it is said after the conversation, and what a copy may not do is refused when it is called.
import type { CoreToolDef } from "./servers";
import { ASK_FROM_BESIDE } from "./prompt";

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

/** The step of a conversation in which it called `Fork`: its copy begins right after that step, with the call answered as the conversation reads it. */
export interface CopyPoint {
  /** The step's calls as the runtime names them, the likeliest first. */
  calls: readonly string[];
  /** Resolves when the conversation goes on (the step may be saved then), true, or its turn is over, false. */
  next(): Promise<boolean>;
}

/** What a copy is for: a routine's run, or a task. */
export type CopyKind = "run" | "task";

export const FORK_NAME = "Fork";
const REPORT = "Your last message here is the report, and the only thing your conversation gets: write there, in full, what you wanted to say, beginning with REPORT:. You read it in the conversation, and tell the person there.";
const HERE: Readonly<Record<CopyKind, string>> = { run: "this is a routine's run beside your conversation", task: "this is a task beside your conversation" };

/** What a copy has like its conversation, and may not use. */
export function notInACopy(kind: CopyKind): Readonly<Record<string, string>> {
  const nobody = `Not sent, and nobody has read it: ${HERE[kind]}, and nothing goes out to the person from here. ${REPORT}`;
  return {
    MessagePerson: nobody, EditMessage: nobody, ReactToMessage: nobody,
    Suggest: `Not proposed: ${HERE[kind]}, and the person isn't here. ${REPORT}`,
    AskUserQuestion: `Not asked: ${HERE[kind]}, and nobody is here to answer. ${ASK_FROM_BESIDE}`,
    [FORK_NAME]: `Not started: ${HERE[kind]}, and a copy isn't copied again. Do the work here yourself.`,
    // Its report would outlive the task and come to the conversation, which is to hear of the task alone.
    ...(kind === "run" ? {} : { Agent: `Not started: ${HERE[kind]}, which starts no agent. Do the work here yourself, or say in your report what an agent should do.` }),
  };
}

/** A tool of a copy: one it may not use says so when it is called. */
export function inACopy(kind: CopyKind): (t: CoreToolDef) => CoreToolDef {
  const not = notInACopy(kind);
  return (t) => (Object.hasOwn(not, t.name) ? { ...t, run: async () => ({ text: not[t.name]!, isError: true }) } : t);
}

/** What a run that is a copy is told, after the conversation and before the routine's words. */
export const copyWords = (name: string): string => [
  `[This is a run of your routine ${JSON.stringify(name)}. You are a copy of yourself as you are at this moment: everything above is your conversation with the person, so you know what it says, and`,
  "nothing you do from here on is seen there. The person isn't here and reads nothing of this: no message and no question goes out. Don't go on with what was being talked about; do what the routine",
  `says until it is done or really can't be. ${ASK_FROM_BESIDE}`,
  "End with your report, short and complete. That last text is all that reaches your conversation, where you decide what to tell them.]",
].join(" ");
/** What a run is told that knows nothing of the conversation (`thread: new`). It has the bot's instructions and tools as the conversation has them, to the letter, so it
 *  reads those out of the cache too: what it is, and that nobody is there, stands here alone. `computer`: where its shell and file tools begin. */
export const aloneWords = (name: string, computer: string): string => [
  `[This is a run of your routine ${JSON.stringify(name)}, beside your conversation with the person. Nothing of that conversation is here: you know your instructions, your memory and what stands below.`,
  `The person isn't here and reads nothing of this: no message and no question goes out. You begin on ${computer}, whatever your conversation is attached to. Do what the routine says until it is done or really can't be.`,
  `${ASK_FROM_BESIDE} End with your report, short and complete. That last text is all that reaches your conversation, where you decide what to tell them.]`,
].join(" ");
/** What a run is told that was to know the conversation, where this environment doesn't have it. */
export const NO_CHAT_HERE = "[This run was to know your conversation with the person, but this environment doesn't have it. Do what the routine's instructions alone let you do, and say in your report what you would have needed.]";

/** What a copy with a task is told, after the conversation and before the task. */
export const taskWords = (title: string): string => [
  `[You are the copy of yourself that you just started with ${FORK_NAME}, for the task ${JSON.stringify(title)}. Everything above is your conversation with the person up to that moment, so you know what it says; nothing you do`,
  "from here on is seen there, and it goes on without you. The person isn't here and reads nothing of this: no message and no question goes out. Don't go on with what was being talked about and answer nothing",
  `of it. Do the task yourself, until it is done or really can't be. ${ASK_FROM_BESIDE}`,
  "Your last message is your report, beginning with REPORT:, and all that reaches your conversation, where you decide what to tell them: what you found or did, what is",
  "still open, and each file you made: its id where you uploaded it with UploadFiles, else its full path. Keep it under 800 words; what is longer goes into a file you name.]",
].join(" ");
/** The same where no copy could be made. */
export const TASK_WITHOUT_CHAT = "[This task was to know your conversation with the person, but it couldn't be read here. Do what the task's own words let you do, and say in your report what you would have needed. Begin your last message with REPORT:, it is all that reaches your conversation.]";
/** Before what the conversation sends to a task that runs. */
export const FROM_THE_CHAT = "[This comes from your conversation, for the task you are at.]";
