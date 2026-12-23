// The slash menu's words for MOSS's own commands: each name, and the one sentence that says what it does.
export const COMMAND_WORDS = {
  model: "Choose the model this session runs on",
  effort: "How long the model thinks before it acts",
  permissions: "What the agent may do without asking you",
  environment: "Where this session works",
  plugins: "The plugins this session has, and all the others",
  mcp: "The connectors this session has, and who needs a sign-in",
  compact: "Free up context by turning the conversation so far into a summary",
  context: "How full the model's context is",
  plan: "Look and plan first, change nothing until you agree",
  diff: "What this session changed in its folder",
  tasks: "What runs beside this session",
  agents: "The agents this session started",
  terminal: "A terminal in the session's folder",
  clear: "Start fresh in the same folder; this session stays as it is",
  "output-style": "How the agent answers: its own way, or one of your styles",
  rewind: "Take the files back to how they were before one of your messages",
  "add-dir": "Give this session another folder to work in",
  memory: "What MOSS's coding agent is told and remembers",
  copy: "Copy the last answer",
  export: "Save this conversation as a file",
  rename: "Give this session another name",
  help: "The keys of this box",
  btw: "Ask something on the side; the conversation doesn't see it",
  fork: "Go on from here in a session of its own",
} as const;

export const COMMAND_TITLES = { model: "Model", permissions: "Permissions", environment: "Environment", plugins: "Plugins", compact: "Compact session" } as const;

/** The same as the search window says them. */
export const ACTION_TITLES: Readonly<Record<string, string>> = {
  model: "Choose the model", effort: "Choose the effort", permissions: "Change the permissions", compact: "Compact session", context: "Show the context", clear: "Start this session over",
  copy: "Copy the last answer", export: "Export this conversation", fork: "Branch off from here",
};

export const TAKES = { rename: "the new name", btw: "your question", skill: "what it should do" } as const;

/** What `/help` lists: a key and what it does. */
/** `running`: what a message sent while the agent works does here. */
export const keyRows = (mod: string, running?: "joins" | "waits"): readonly [string, string][] => [
  ["Send", "Return"], ...(running === "joins" ? [["While it works: after its next step", "Return"], ["While it works: queue", `${mod}Return`]] as [string, string][] : running === "waits" ? [["While it works: queue", "Return"]] as [string, string][] : []), ["New line", "Shift+Return"], ["Stop the agent", "Esc"], ["Attach files", `${mod}U`], ["Commands", "/"],
];
