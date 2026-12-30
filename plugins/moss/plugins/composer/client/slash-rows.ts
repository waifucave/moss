import { windowText } from "./window-text";
// What the slash menu shows for what is typed, apart from the DOM. Everything a line can begin with is one `SlashEntry`, whoever brings it:
// MOSS's own commands and the session's settings, the agent's commands and skills, the plugins' commands. With only `/` typed the menu is
// the short one (skills, settings, "All commands"); a letter more makes it one list of everything that matches.
import { armedFor, displayNames, matchCommands, shortName, type SlashCommand } from "./slash";

/** One thing the menu offers. The search window's actions have the same shape. */
export interface SlashEntry {
  id: string;
  /** What stands after the `/`. */
  name: string;
  /** Its words as a setting of the first menu ("Compact session"). */
  title?: string;
  /** One sentence: the note beside the marked row. */
  about?: string;
  /** What is set now. */
  value?: string;
  /** Found by these too. */
  words?: readonly string[];
  /** It takes text after its name, and what that is. */
  takes?: string;
  /** It reads what follows its name, though it doesn't wait for any. */
  reads?: true;
  /** Why it can't be had now: listed, never run. */
  unavailable?: string;
  skill?: boolean;
  /** One of the session's settings in the first menu, in the order given. */
  setting?: boolean;
  /** Whose it is, where it isn't MOSS's: said when two have one name. An agent's own always says it. */
  whose?: string;
  agent?: boolean;
  /** Its choices, in a menu beside it. */
  choices?: () => SlashGroup[];
  /** Only says something ("Local"). */
  still?: boolean;
  /** Called inside the person's own key press or click. */
  run?: (rest: string) => void;
}

export interface SlashRow {
  key: string;
  label: string;
  value?: string;
  /** The small grey word at the end: whose it is. */
  whose?: string;
  about?: string;
  checked?: boolean;
  quiet?: boolean;
  off?: boolean;
  choices?: () => SlashGroup[];
  /** Enter without a pick by the arrows runs it only when it can be no other: a plugin's command. */
  careful?: boolean;
  /** The line as this row completes it. */
  line?: string;
  pick?: () => void;
}

export interface SlashGroup { title?: string; rows: SlashRow[] }

export const ALL_SKILLS = "all-skills";
export const ALL_COMMANDS = "all-commands";
const SKILLS_FIRST = 3;

const W = {
  get skills() { return windowText("moss.composer.slash.skills"); },
  get allSkills() { return windowText("moss.composer.slash.allSkills"); },
  get allCommands() { return windowText("moss.composer.slash.allCommands"); },
};

export interface SlashMenuInput {
  entries: readonly SlashEntry[];
  commands: readonly SlashCommand[];
  /** The skills used last, by name, the newest first. */
  recent: readonly string[];
  token: string;
  rest: string;
  /** A space follows the name: only that one is meant. */
  named: boolean;
  onLine: (line: string) => void;
  onCommand: (command: SlashCommand, rest: string, display: string) => void;
}

/** The menu's groups, and whether a plugin's command is the one meant (`armed`, by its row's key). */
export function slashGroups(i: SlashMenuInput): { groups: SlashGroup[]; armed?: string } {
  const skills = i.entries.filter((e) => e.skill);
  const others = i.entries.filter((e) => !e.skill);
  const commands = i.commands.map((c) => ({ c, display: displayNames(i.commands).get(c.name)! }));
  // How many answer to each name: only then does a row say whose it is.
  const count = new Map<string, number>();
  for (const n of [...i.entries.map((e) => e.name), ...i.commands.map((c) => shortName(c.name))]) count.set(n.toLowerCase(), (count.get(n.toLowerCase()) ?? 0) + 1);
  const twice = (name: string) => count.get(name.toLowerCase())! > 1;
  // A plugin's skill goes by its own name, without the plugin's id before it: in a row's width three of one plugin's read the same. Two that share a
  // name keep the whole of it, as what is written in the box always does.
  const own = (name: string) => name.slice(name.lastIndexOf(":") + 1);
  const owns = new Map<string, number>();
  for (const n of [...i.entries.map((e) => own(e.name)), ...i.commands.map((c) => shortName(c.name))]) owns.set(n.toLowerCase(), (owns.get(n.toLowerCase()) ?? 0) + 1);
  const called = (e: SlashEntry) => (e.skill && own(e.name) !== "" && owns.get(own(e.name).toLowerCase()) === 1 ? own(e.name) : e.name);

  const entryRow = (e: SlashEntry, asSetting = false): SlashRow => {
    const whose = e.agent || twice(e.name) ? e.whose ?? "MOSS" : undefined;
    const about = e.unavailable ?? e.about;
    return {
      key: e.id, label: asSetting ? e.title ?? e.name : called(e),
      ...(asSetting && e.value !== undefined ? { value: e.value } : {}),
      ...(whose !== undefined && !asSetting ? { whose } : {}),
      ...(about ? { about } : {}),
      ...(e.unavailable !== undefined ? { off: true } : {}),
      ...(e.choices !== undefined && e.unavailable === undefined ? { choices: e.choices } : {}),
      line: `/${e.name} ${i.rest}`,
      ...(e.unavailable !== undefined || e.still || e.run === undefined ? {} : {
        // One that takes text waits for it, unless its name is already written out.
        pick: () => (e.takes !== undefined && !(i.token.toLowerCase() === e.name.toLowerCase()) ? i.onLine(`/${e.name} `) : e.run!(i.token.toLowerCase() === e.name.toLowerCase() ? i.rest : "")),
      }),
    };
  };
  const commandRow = ({ c, display }: { c: SlashCommand; display: string }): SlashRow => ({
    key: c.name, label: display, careful: true, line: `/${display} ${i.rest}`,
    ...(twice(shortName(c.name)) ? { whose: c.pluginName } : {}),
    about: c.description === "" ? c.pluginName : `${c.description} (${c.pluginName})`,
    pick: () => i.onCommand(c, i.rest, display),
  });
  const all = () => [...others.filter((e) => !e.still).map((e) => entryRow(e)), ...commands.map(commandRow)];

  if (i.token === "" && !i.named) {
    const last = [...i.recent.flatMap((n) => skills.filter((s) => s.name === n)), ...skills.filter((s) => !i.recent.includes(s.name))].slice(0, SKILLS_FIRST);
    const groups: SlashGroup[] = [
      ...(skills.length > 0 ? [{ title: W.skills, rows: [...last.map((e) => entryRow(e)), ...(skills.length > last.length ? [{ key: ALL_SKILLS, label: W.allSkills, quiet: true, choices: () => [{ rows: skills.map((e) => entryRow(e)) }] }] : [])] }] : []),
      { rows: others.filter((e) => e.setting).map((e) => entryRow(e, true)) },
      { rows: all().length > 0 ? [{ key: ALL_COMMANDS, label: W.allCommands, quiet: true, choices: () => [{ rows: all() }] }] : [] },
    ];
    return { groups: groups.filter((g) => g.rows.length > 0) };
  }

  const t = i.token.toLowerCase();
  // A name written out whose choices are many: what follows narrows them ("/model opus").
  const meant = i.entries.find((e) => e.name.toLowerCase() === t && e.choices !== undefined && e.unavailable === undefined);
  if (meant !== undefined && (i.named || i.rest !== "")) {
    const word = i.rest.toLowerCase();
    const groups = meant.choices!().map((g) => ({ ...g, rows: g.rows.flatMap((r) => (r.choices !== undefined ? r.choices().flatMap((x) => x.rows) : [r])).filter((r) => r.label.toLowerCase().includes(word)) }));
    return { groups: groups.filter((g) => g.rows.length > 0) };
  }
  const found = (e: SlashEntry): number => {
    const keys = [e.name, e.name.slice(e.name.lastIndexOf(":") + 1), ...(e.setting ? [e.title ?? ""] : [])].map((k) => k.toLowerCase());
    if (e.name.toLowerCase() === t) return 0;
    if (i.named) return -1;
    // The other words it is found by come after every name.
    return keys.some((k) => k.startsWith(t)) ? 1 : keys.some((k) => k.includes(t)) ? 2 : (e.words ?? []).some((k) => k.toLowerCase().includes(t)) ? 3 : -1;
  };
  const items = matchCommands(i.commands, i.token);
  const commandRank = (display: string, full: string) => (display.toLowerCase() === t || full.toLowerCase() === t ? 0 : display.toLowerCase().startsWith(t) ? 1 : 2);
  const rows = [
    ...i.entries.filter((e) => !e.still).map((e) => ({ rank: found(e), row: entryRow(e) })).filter((r) => r.rank >= 0),
    ...items.map((x) => ({ rank: commandRank(x.display, x.command.name), row: commandRow({ c: x.command, display: x.display }) })).filter((r) => !i.named || r.rank === 0 || items.length === 1 || items.every((o) => commandRank(o.display, o.command.name) > 0)),
  ].sort((a, b) => a.rank - b.rank).map((r) => r.row);
  // Whether the first of the plugins' commands is the only one the name can mean, MOSS's own and the agent's counted.
  const top = items[0];
  const alone = top !== undefined && armedFor(items, top, i.token) && !i.entries.some((e) => found(e) === 0 || (found(e) === 1 && commandRank(top.display, top.command.name) > 0));
  return { groups: rows.length > 0 ? [{ rows }] : [], ...(alone ? { armed: top.command.name } : {}) };
}
