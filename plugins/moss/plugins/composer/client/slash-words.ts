import { windowText } from "./window-text";
// The slash menu's words for MOSS's own commands: each name, and the one sentence that says what it does.
export const COMMAND_WORDS = {
  get model() { return windowText("moss.composer.command_words.model"); },
  get effort() { return windowText("moss.composer.command_words.effort"); },
  get permissions() { return windowText("moss.composer.command_words.permissions"); },
  get environment() { return windowText("moss.composer.command_words.environment"); },
  get plugins() { return windowText("moss.composer.command_words.plugins"); },
  get mcp() { return windowText("moss.composer.command_words.mcp"); },
  get compact() { return windowText("moss.composer.command_words.compact"); },
  get context() { return windowText("moss.composer.command_words.context"); },
  get plan() { return windowText("moss.composer.command_words.plan"); },
  get diff() { return windowText("moss.composer.command_words.diff"); },
  get tasks() { return windowText("moss.composer.command_words.tasks"); },
  get agents() { return windowText("moss.composer.command_words.agents"); },
  get terminal() { return windowText("moss.composer.command_words.terminal"); },
  get clear() { return windowText("moss.composer.command_words.clear"); },
  get "output-style"() { return windowText("moss.composer.command_words.output-style"); },
  get rewind() { return windowText("moss.composer.command_words.rewind"); },
  get "add-dir"() { return windowText("moss.composer.command_words.add-dir"); },
  get memory() { return windowText("moss.composer.command_words.memory"); },
  get copy() { return windowText("moss.composer.command_words.copy"); },
  get export() { return windowText("moss.composer.command_words.export"); },
  get rename() { return windowText("moss.composer.command_words.rename"); },
  get help() { return windowText("moss.composer.ui.theKeysOfThisBox"); },
  get btw() { return windowText("moss.composer.command_words.btw"); },
  get fork() { return windowText("moss.composer.command_words.fork"); },
} as const;

export const COMMAND_TITLES = { get model() { return windowText("moss.composer.command_titles.model"); }, get permissions() { return windowText("moss.composer.command_titles.permissions"); }, get environment() { return windowText("moss.composer.command_titles.environment"); }, get plugins() { return windowText("moss.composer.command_titles.plugins"); }, get compact() { return windowText("moss.composer.command_titles.compact"); } } as const;

/** The same as the search window says them. */
export const ACTION_TITLES: Readonly<Record<string, string>> = {
  get model() { return windowText("moss.composer.action_titles.model"); }, get effort() { return windowText("moss.composer.action_titles.effort"); }, get permissions() { return windowText("moss.composer.action_titles.permissions"); }, get compact() { return windowText("moss.composer.action_titles.compact"); }, get context() { return windowText("moss.composer.action_titles.context"); }, get clear() { return windowText("moss.composer.action_titles.clear"); },
  get copy() { return windowText("moss.composer.action_titles.copy"); }, get export() { return windowText("moss.composer.action_titles.export"); }, get fork() { return windowText("moss.composer.action_titles.fork"); },
};

export const TAKES = { get rename() { return windowText("moss.composer.takes.rename"); }, get btw() { return windowText("moss.composer.takes.btw"); }, get skill() { return windowText("moss.composer.takes.skill"); } } as const;

/** What `/help` lists: a key and what it does. */
/** `running`: what a message sent while the agent works does here. */
export const keyRows = (mod: string, running?: "joins" | "waits"): readonly [string, string][] => [
  [windowText("moss.composer.keys.send"), "Return"], ...(running === "joins" ? [[windowText("moss.composer.keys.step"), "Return"], [windowText("moss.composer.keys.queue"), `${mod}Return`]] as [string, string][] : running === "waits" ? [[windowText("moss.composer.keys.queue"), "Return"]] as [string, string][] : []), [windowText("moss.composer.keys.newLine"), "Shift+Return"], [windowText("moss.composer.keys.stop"), "Esc"], [windowText("moss.composer.keys.attach"), `${mod}U`], [windowText("moss.composer.keys.commands"), "/"],
];
