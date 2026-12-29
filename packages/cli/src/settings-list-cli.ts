// `moss settings`: the one settings list (G1) from the terminal. It reads and changes the same entries as the app's
// Settings pages and a paired phone, on this environment or another of yours, through `settings.list`,
// `settings.choices` and `settings.set`.
//
// * A key is never taken from the command line: `moss settings set <key entry>` reads it masked (or from stdin).
// * On this environment the terminal may raise the level to Fully automatic as it is; on another environment the
//   terminal asks first and sends `confirmed: true` only after a yes.
import { answered } from "./command-failure";
import { SETTINGS_LIST_METHODS, type SettingsComputerList, type SettingsEntry, type SettingValue } from "@waifucave/moss-protocol";

type Call = (method: string, params: unknown) => Promise<unknown>;
export interface SettingsCliIo {
  /** A yes/no question in the terminal; false when there is no terminal. */
  ask(question: string): Promise<boolean>;
  /** A key, read masked (or from stdin). */
  readKey(): Promise<string>;
}

export const SETTINGS_USAGE = "usage: moss settings [list] [--on <environment>] | get <id> [--on <environment>] | set <id> <value> [--on <environment>] | choices <list> [--on <environment>]";

const M = SETTINGS_LIST_METHODS;

function shown(e: SettingsEntry): string {
  if (e.kind === "secret") return e.set === true ? "(set)" : "(not set)";
  if (e.value === undefined || e.value === null) return "-";
  const choice = e.choices?.find((c) => c.value === e.value);
  return choice !== undefined ? `${choice.title} (${String(e.value)})` : typeof e.value === "string" ? e.value : String(e.value);
}

const changeNote = (e: SettingsEntry): string =>
  e.change === "no" ? "  [shown only]" : e.change === "here" ? `  [${e.hereLine ?? "only on its own environment"}]` : e.change === "confirm" ? "  [asks]" : "";

function printList(computers: SettingsComputerList[]): string {
  const out: string[] = [];
  for (const c of computers) {
    const state = c.self ? "this environment" : c.older === true ? "older MOSS" : c.online ? "online" : `${c.computer} is offline`;
    out.push(`${c.computer} (${state}${c.asOf !== undefined && !c.self ? `, as of ${new Date(c.asOf).toISOString()}` : ""})`);
    let section = "";
    for (const e of c.entries) {
      if (e.section !== section) { section = e.section; out.push(`  ${section}`); }
      out.push(`    ${e.id}  ${e.title}: ${shown(e)}${changeNote(e)}`);
    }
    if (c.entries.length === 0) out.push("    (nothing listed yet)");
  }
  return out.join("\n") || "No environments yet.";
}

/** The typed value for the entry's kind. */
export function parseValue(e: SettingsEntry, raw: string): SettingValue {
  if (raw === "none" && e.kind !== "text") return null;
  if (e.kind === "toggle") {
    if (["on", "true", "yes"].includes(raw)) return true;
    if (["off", "false", "no"].includes(raw)) return false;
    throw new Error(`${e.title} takes on or off`);
  }
  if (e.kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n) || raw.trim() === "") throw new Error(`${e.title} takes a number`);
    return n;
  }
  if (e.choices !== undefined) {
    const c = e.choices.find((x) => String(x.value) === raw) ?? e.choices.find((x) => x.title.toLowerCase() === raw.toLowerCase());
    if (c === undefined) throw new Error(`${e.title} takes one of: ${e.choices.map((x) => String(x.value)).join(", ")}`);
    return c.value as SettingValue;
  }
  return raw;
}

function takeOn(args: string[]): { on?: string; rest: string[] } {
  const at = args.indexOf("--on");
  if (at < 0) return { rest: args };
  const on = args[at + 1];
  if (on === undefined || on.startsWith("-")) throw new Error(SETTINGS_USAGE);
  return { on, rest: [...args.slice(0, at), ...args.slice(at + 2)] };
}

export async function runSettings(argv: readonly string[], call: Call, io: SettingsCliIo): Promise<string> {
  const [first, ...more] = argv;
  const verb = first === undefined || first === "--on" ? "list" : first;
  const { on, rest } = takeOn(first === "--on" ? [first, ...more] : more);
  const list = async (computer?: string) =>
    answered(M.settingsList.result, await call("settings.list", computer === undefined ? {} : { computer })).computers;
  const target = async (): Promise<{ c: SettingsComputerList; all: SettingsComputerList[] }> => {
    const all = await list(on);
    const c = on === undefined ? all.find((x) => x.self) : all[0];
    if (c === undefined) throw new Error(on === undefined ? "This environment isn't set up yet." : `There is no environment named ${on}`);
    return { c, all };
  };
  if (verb === "list") {
    if (rest.length > 0) throw new Error(SETTINGS_USAGE);
    return printList(await list(on));
  }
  if (verb === "choices") {
    if (rest.length !== 1) throw new Error(SETTINGS_USAGE);
    const { c } = await target();
    const r = answered(M.settingsChoices.result, await call("settings.choices", { computer: c.computer, list: rest[0] }));
    if (rest[0] === "telemetry.preview") return r.choices.map(x => x.title).join("");
    return r.choices.map((x) => `${String(x.value)}  ${x.title}`).join("\n") || "No choices.";
  }
  if (verb === "get") {
    if (rest.length !== 1) throw new Error(SETTINGS_USAGE);
    const { c } = await target();
    const e = c.entries.find((x) => x.id === rest[0]);
    if (e === undefined) throw new Error(`There is no setting ${rest[0]} on ${c.computer}`);
    return `${e.title}: ${shown(e)}${changeNote(e)}${e.help !== undefined ? `\n${e.help}` : ""}`;
  }
  if (verb === "set") {
    const { c } = await target();
    const e = c.entries.find((x) => x.id === rest[0]);
    if (e === undefined) throw new Error(rest[0] === undefined ? SETTINGS_USAGE : `There is no setting ${rest[0]} on ${c.computer}`);
    // A key is read, never typed on the command line (it would stay in the shell's history).
    if (e.kind === "secret") {
      if (rest.length === 2 && rest[1] === "none") {
        rest.length = 2;
      } else if (rest.length !== 1) {
        throw new Error(`Type the key when asked: moss settings set ${e.id}${on !== undefined ? ` --on ${on}` : ""}`);
      }
    } else if (rest.length !== 2) {
      throw new Error(SETTINGS_USAGE);
    }
    if (e.change === "no") throw new Error(`${e.title} can't be changed from Settings`);
    if (e.change === "here" && !c.self) throw new Error(e.hereLine ?? `Do this on ${c.computer}`);
    let value: SettingValue;
    if (e.kind === "secret") {
      if (rest[1] === "none") value = null;
      else {
        const key = (await io.readKey()).trim();
        if (!key || key.length > 8192 || /[\r\n]/.test(key)) throw new Error("Enter one key.");
        value = key;
      }
    } else {
      value = parseValue(e, rest[1]!);
    }
    // The terminal on its own environment raises as it is; for another environment it asks here first.
    const chosen = e.choices?.find((x) => x.value === value);
    let confirmed: boolean | undefined;
    if (!c.self && chosen?.confirm === true && e.value !== value) {
      if (!(await io.ask(`${e.title}: change it to ${chosen.title} on ${c.computer}? Its agents will act without asking. [y/N] `))) throw new Error("Nothing changed.");
      confirmed = true;
    }
    let r;
    try {
      r = answered(M.settingsSet.result, await call("settings.set", { computer: c.computer, id: e.id, value, ...(confirmed ? { confirmed } : {}) }));
    } catch (error) {
      // Never pass on an error that could hold the key typed.
      if (e.kind === "secret") throw new Error("MOSS could not save the key. Check the key and try again.");
      throw error;
    }
    return `${r.entry.title}: ${shown(r.entry)}`;
  }
  throw new Error(SETTINGS_USAGE);
}
