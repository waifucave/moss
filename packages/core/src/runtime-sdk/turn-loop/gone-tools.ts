// Tools a session no longer has, though its older conversation may still call one: the call is answered with what to use instead, never as an unknown
// tool. A tool of the same name the session does have is left alone.
import type { HookCallbackMatcher } from "@waifucave/clover-agent-sdk";

/** The runtime's own second pair for messaging, in any of MOSS's sessions (`embedded-session.ts`). */
export const GONE_TWINS: Readonly<Record<string, string>> = {
  mcp__moss__send_message: "This tool is now SendMessage: call it with to and message.",
  mcp__moss__list_agents: "This tool is now ListAgents. A session without it finds others with ListSessions.",
};

const NO_TASK_LIST = "There is no task list here any more. Keep track of the steps yourself and go on with the work.";

/** The runtime's own among them. */
export const GONE_BUILTINS = ["TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TaskOutput"] as const;

const ROUTINE_TOOLS = "Routine is now four tools: CreateRoutine, EditRoutine, ListRoutines and DeleteRoutine. A new one takes name, instructions, schedule or trigger, and thread: main, fork or new.";

/** What a bot no longer has. */
export const GONE_BOT_TOOLS: Readonly<Record<string, string>> = {
  TaskCreate: NO_TASK_LIST,
  TaskUpdate: NO_TASK_LIST,
  TaskGet: NO_TASK_LIST,
  TaskList: NO_TASK_LIST,
  TaskOutput: "TaskOutput is gone: read the output file with Read. Its path is in the answer that started the command and in the notice that it ended.",
  send_file: 'send_file is gone: write the file in your message, in a closed moss-bot block such as {"type":"files","items":["/full/path/report.pdf"]}. It then shows as an attachment.',
  RequestAccess: "RequestAccess is gone: run the command. When the sandbox stops it at a folder, MOSS asks for that folder itself and tells you.",
  Routine: ROUTINE_TOOLS, mcp__moss_core__Routine: ROUTINE_TOOLS,
  EditBotInstructions: "EditBotInstructions is now EditBot, which changes everything about a bot: its bot and instructions fields are the same. Load it with Glossary and call it.",
};

/** The same for a bot that messages the person with a tool (`bots/messages/`). */
export const GONE_OWN_THREAD: Readonly<Record<string, string>> = { ...GONE_BOT_TOOLS, send_file: "send_file is gone: put the file into the library with UploadFiles and send its id with MessagePerson, in attachmentIds." };

/** Answers, before anything is asked about it, what a copy of a conversation may not use and what would show a card or cost a start: by its plain name, or the one
 *  it has on the core's server. The rest says so itself when it runs. */
export const notInACopyHook = (not: Readonly<Record<string, string>>): HookCallbackMatcher =>
  goneToolsHook(Object.fromEntries(["AskUserQuestion", "Fork", "Agent"].flatMap((name) => (not[name] === undefined ? [] : [[name, not[name]!], [`mcp__moss_core__${name}`, not[name]!]]))));

/** Answers a call to a tool of `gone` that the session doesn't have (`has`). */
export function goneToolsHook(gone: Readonly<Record<string, string>>, has: (name: string) => boolean = () => false): HookCallbackMatcher {
  return {
    hooks: [async (input) => {
      const name = (input as { tool_name?: unknown }).tool_name;
      const say = typeof name === "string" && Object.hasOwn(gone, name) && !has(name) ? gone[name] : undefined;
      return say === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: say } };
    }],
  };
}
