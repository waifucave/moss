// The background commands of a coding session's agent run with its runtime, and the runtime with the engine. What runs is written in the
// session's meta, so that one a restart, a crash or a new runtime stopped is said so: a line in the conversation (the one of a command
// that ended, as stopped), and a line for its agent ahead of its next message, which would otherwise go on as if the command still ran.

/** One command the meta holds. `engine`: run by the engine itself, so a new runtime leaves it. `cut`: said stopped, its agent not told yet. */
export interface KeptCommand { id: string; title: string; engine?: true; cut?: true }

/** The most a session's meta holds. */
export const COMMANDS_MAX = 50;

export function isKeptCommand(v: unknown): v is KeptCommand {
  const c = v as KeptCommand;
  return typeof c === "object" && c !== null && typeof c.id === "string" && c.id.length > 0 && c.id.length <= 256 && typeof c.title === "string" && c.title.length > 0 && c.title.length <= 300;
}

/** What the agent reads ahead of the next message. */
export function cutCommandsNote(cut: readonly KeptCommand[]): string {
  const one = cut.length === 1;
  return `[${one ? "This background command was" : "These background commands were"} stopped when MOSS restarted or your runtime was started again, and no longer ${one ? "runs" : "run"}. Nothing starts ${one ? "it" : "them"} again by itself.\n${cut.map((c) => `- ${c.title}`).join("\n")}]`;
}
