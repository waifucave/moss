// The settings file as the person reads and changes it on a paired phone (`settings.file`, `settings.saveFile`): the desktop opens the same file in
// their own editor. A change counts at once, by the same watcher. Three things differ from an editor beside the file:
// * What reads as a key stays here: a phone may store one and never reads one back. It is sent as `SETTINGS_FILE_HIDDEN`, and left as it is there, the
//   value on the disk is kept.
// * A text MOSS couldn't read as its settings is not written, so nobody leaves an environment that starts without them.
// * One that changed since it was opened is not written over, unless the person was told and chose so (as `session.saveFile`).
import { statSync } from "node:fs";
import { SETTINGS_FILE_HIDDEN, SETTINGS_FILE_MAX } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { readSettingsText, settingsProblem, writeStoredSettings } from "../settings";

type Json = Record<string, unknown>;
type Stamp = { size: number; modified: number };
type Saved = { saved: true } & Stamp | { saved: false; why: "changed" | "invalid"; say?: string };

/** A name whose value is a key: what an MCP server is given to sign in with, however it was typed. */
const KEY_NAME = /secret|token|password|passwd|authorization|cookie|credential|api[-_]?key|private[-_]?key/i;
/** A sign-in inside an address. */
const SIGN_IN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*@/i;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether the text at this place stays here: a connector's environment and headers whole, and what is named or looks like a key anywhere. */
function staysHere(path: readonly string[], text: string, before: unknown): boolean {
  if (text === "") return false;
  const name = path.at(-1) ?? "";
  if (path[0] === "mcpServers" && (path[2] === "env" || path[2] === "headers")) return true;
  if (KEY_NAME.test(name) || SIGN_IN.test(text)) return true;
  // A command's words: `--api-key=…`, or the word after `--api-key`.
  return path.at(-2) === "args" && ((text.includes("=") && KEY_NAME.test(text.slice(0, text.indexOf("=")))) || (typeof before === "string" && before.startsWith("-") && !before.includes("=") && KEY_NAME.test(before)));
}

/** The same value with every text `at` decides on another way. */
function mapped(value: unknown, at: (path: readonly string[], text: string, before: unknown) => unknown, path: readonly string[] = [], before?: unknown): unknown {
  if (typeof value === "string") return at(path, value, before);
  if (Array.isArray(value)) return value.map((v, i) => mapped(v, at, [...path, String(i)], value[i - 1]));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapped(v, at, [...path, k])]));
  return value;
}

const at = (value: unknown, path: readonly string[]): unknown => path.reduce<unknown>((v, k) => (Array.isArray(v) ? v[Number(k)] : isObject(v) && Object.hasOwn(v, k) ? v[k] : undefined), value);
const shown = (raw: Json): { value: Json; hidden: number } => {
  let hidden = 0;
  const value = mapped(raw, (path, text, before) => { if (!staysHere(path, text, before)) return text; hidden++; return SETTINGS_FILE_HIDDEN; }) as Json;
  return { value, hidden };
};

/** The file's own size and time, or undefined where there is none. */
function stampOf(path: string): Stamp | undefined {
  try { const s = statSync(path); return { size: s.size, modified: Math.floor(s.mtimeMs) }; } catch { return undefined; }
}

function parsed(text: string): Json | undefined {
  try { const v: unknown = JSON.parse(text); return isObject(v) ? v : undefined; } catch { return undefined; }
}

export function readSettingsFile(path: string): { text: string; hidden: number } & Stamp {
  const stamp = stampOf(path);
  if (stamp === undefined) throw new ContractError("not_found", "Nothing is set on this environment yet, so there is no file.");
  const raw = parsed(readSettingsText(path));
  if (raw === undefined) throw new ContractError("refused", "MOSS can't read the settings file there. Open it on that environment.");
  const { value, hidden } = shown(raw);
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (text.length > SETTINGS_FILE_MAX) throw new ContractError("refused", "The settings file is too long to change here. Open it on that environment.");
  return { text, hidden, ...stamp };
}

/** (Nothing here waits: between the look at the file and its writing nothing else of the engine runs.) */
export function saveSettingsFile(path: string, text: string, was: Stamp | undefined): Saved {
  const now = stampOf(path);
  if (now === undefined) throw new ContractError("not_found", "Nothing is set on this environment yet, so there is no file.");
  if (was !== undefined && (now.size !== was.size || now.modified !== was.modified)) return { saved: false, why: "changed" };
  const typed = parsed(text);
  if (typed === undefined) return { saved: false, why: "invalid" };
  const stored = parsed(readSettingsText(path)) ?? {};
  let lost: string | undefined;
  const whole = mapped(typed, (place, word) => {
    if (word !== SETTINGS_FILE_HIDDEN) return word;
    const kept = at(stored, place);
    if (typeof kept !== "string") lost ??= place.join(".");
    return kept;
  }) as Json;
  const say = lost ?? settingsProblem(whole);
  if (say !== undefined) return { saved: false, why: "invalid", say: say.slice(0, 300) };
  writeStoredSettings(path, whole);
  return { saved: true, ...stampOf(path)! };
}
