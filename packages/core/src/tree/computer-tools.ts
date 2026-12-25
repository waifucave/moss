// MOSS's own tools for an attached session (`route.ts`, `ShellMode`): `list_environments`, `attach_environment` and
// `transfer_files`, as core tools (`moss_core`, a `CoreToolDef` each). They exist only in attached mode; a by-folder session
// is taught `cd home/<Computer>/…` and `cp`/`mv` instead and is offered none of them.
//
// To an agent the person's computers are ENVIRONMENTS (the owner's ruling of 12-18), in the shape of Codex's environment tools:
// * `list_environments`: `environments`, each with its `environment_id` (the first 8 characters of its paired device's id, a
//   fixed length, so an id the model saw never changes when another computer is paired), `name`, `description`, `kind`, `os`,
//   `list_index`, `status`, `selected_for_turn` (the one this session's tools act on) and `session_start` (the one it runs on).
// * `attach_environment {environment_id | list_index, strict_match?, folder?}`: from now on Bash and the file tools act there,
//   until attach_environment is called again. It answers one of three: attached, unavailable (offline) or not_found. An offline,
//   unknown or ambiguous one changes nothing. Attached to one that goes off later, a call answers `environment offline`; the session
//   stays attached (no fall back to another).
// * `transfer_files {from, to, move?}`: files between environments by the direct path (`TreeTools.transferFiles`); a path may
//   name its environment by name or by environment_id (`home/<id>/…`).
//
// Each answer is plain `key: value` text for the model, and the same fields as structured content (`CoreToolResult.fields`) for
// a script tool. Code identifiers, wire names, settings keys and tree paths keep the word computer.
//
// Everything here reads memory only (the directory's view of each computer); nothing waits on a disk, a link or a process.
import { PHONE_BROWSER_CLICKS } from "@waifucave/moss-protocol";
import type { CoreToolDef, CoreToolResult } from "../runtime-sdk/turn-loop/servers";
import { ATTACH_BUILTINS_CLAUSE, DETACH_BUILTINS_CLAUSE } from "../agents/bridge/attached";
import type { PhoneEnvironment, TreeRouter } from "./route";
import { otherToolsLine } from "./run-tool-call";
import type { TreeComputer, TreeDirectory } from "./tree";

/** The attached computer of each session, in memory, BY ITS DEVICE ID (its name when the directory knows no device): a rename
 *  or a restart keeps it. A session started from another (a side thread from its bot's conversation) begins on its parent's
 *  current computer; moving it afterwards never moves the parent. */
export class AttachmentBook {
  readonly #by = new Map<string, string>();
  /** The sessions recorded as attached (their calls pick their environment by attaching), whether they moved yet or not. */
  readonly #attachedMode = new Set<string>();
  /** Every device (or name) each session has been attached to: the tools only those environments have are what its tool search
   *  finds (`tree/run-tool.ts`). */
  readonly #seen = new Map<string, Set<string>>();
  set(session: string, device: string): void {
    this.#by.set(session, device);
    this.#attachedMode.add(session);
    let seen = this.#seen.get(session);
    if (seen === undefined) this.#seen.set(session, (seen = new Set()));
    seen.add(device);
  }
  get(session: string): string | undefined {
    return this.#by.get(session);
  }
  /** The session was attached to `device` (or a name) before, as its record says: what its tool search finds, not where it is. */
  saw(session: string, device: string): void {
    let seen = this.#seen.get(session);
    if (seen === undefined) this.#seen.set(session, (seen = new Set()));
    seen.add(device);
  }
  /** The session is an attached one (it starts where it runs, so nothing is `set` for it yet). */
  markAttached(session: string): void {
    this.#attachedMode.add(session);
  }
  isAttached(session: string): boolean {
    return this.#attachedMode.has(session);
  }
  /** The devices (or names) the session has been attached to, in the order first met. */
  seen(session: string): readonly string[] {
    return [...(this.#seen.get(session) ?? [])];
  }
  drop(session: string): void {
    this.#by.delete(session);
    this.#attachedMode.delete(session);
    this.#seen.delete(session);
  }
}

/** The name of the phone a session is attached to now, or undefined: the book holds a phone by its device id, as a computer. */
export function attachedPhoneName(book: Pick<AttachmentBook, "get">, phones: readonly Pick<PhoneEnvironment, "device" | "name">[], session: string): string | undefined {
  const at = book.get(session);
  return at === undefined ? undefined : phones.find((p) => p.device === at || p.name === at)?.name;
}

/** What the runtime's script tool needs of the session's environments to key its lock (one per environment): the NAMES, lowercased.
 *  `localName` is the environment the session runs in, `attachedComputer` the one it acts in now (the same name when it is not
 *  attached elsewhere). A call's own per-call value is its `environment_id` as the model wrote it: an environment id or a name.
 *  Routing uses device ids (`BotSessionDriver.computerFor`), never these. */
export interface RuntimeComputerHints {
  localName: string;
  attachedComputer: string;
}

/** Where the host gives the runtime those hints. THE SEAM: the runtime's side takes them in two ways, which the daemon
 *  connects when the runtime has them: in-process, as a session option the query is opened with (read at each (re)open of its
 *  runtime); for an embedded Worker, as a host-to-runtime message (the Worker's control channel of
 *  `@waifucave/clover-agent-runtime/embedded-host`, which `runtime-sdk/embedded.ts` `spawn` starts), so a later attach
 *  reaches a runtime already running. `apply` settles once the runtime has the new value: an attach answers after it. */
export interface RuntimeComputerHintsSink {
  apply(session: string, hints: RuntimeComputerHints): void | Promise<void>;
}

export const runtimeComputerHints = (localName: string, attachedComputer: string): RuntimeComputerHints => ({ localName: localName.toLowerCase(), attachedComputer: attachedComputer.toLowerCase() });

/** The input-schema fragment of the optional per-call `environment_id` field a MOSS tool that acts on a computer carries, and
 *  only when the person has two or more (with one there is nothing to choose). `{}` otherwise. The value is matched as
 *  `attach_environment` matches without `strict_match` (an id, a longer prefix of the device's id, or a name); the door
 *  (`TreeDoor.dispatchRoutedCall`) resolves it before anything runs. */
export function computerField(names: readonly string[]): Record<string, unknown> {
  return names.length < 2 ? {} : {
    environment_id: { type: "string", description: `The environment this call runs in instead of the attached one, by its environment_id or name (${names.join(", ")}).` },
  };
}

// ---- environments ---------------------------------------------------------------------------------------------------------

/** How many characters of the device id an environment_id is. */
export const ENVIRONMENT_ID_LENGTH = 8;

/** `phone`: a paired phone (`phone-holder.ts`): an environment with the files of its MOSS folder and, on an iPhone, the built-in browser
 *  (`browser/phone.ts`); no shell. It is online only while its app is open and connected. */
export type EnvironmentKind = "desktop" | "headless" | "phone" | "unknown";
export type EnvironmentOs = "macos" | "linux" | "windows" | "ios" | "android" | "unknown";
export type EnvironmentStatus = "online" | "attached" | "offline" | "unknown";

/** One environment as `list_environments` gives it. */
export interface EnvironmentEntry {
  environment_id: string;
  name: string;
  description: string;
  kind: EnvironmentKind;
  os: EnvironmentOs;
  list_index: number;
  status: EnvironmentStatus;
  selected_for_turn: boolean;
  session_start: boolean;
}

/** One environment as the tools know it: its entry, its full device id and its old names. */
export interface KnownEnvironment {
  entry: EnvironmentEntry;
  device: string | undefined;
  aliases: readonly string[];
}

const OS_NAMES: Record<string, string> = { macos: "macOS", linux: "Linux", windows: "Windows", ios: "iOS", android: "Android" };
const osName = (os: string | undefined): string | undefined => (os === undefined ? undefined : (OS_NAMES[os] ?? os));

/** An environment's id: the first `ENVIRONMENT_ID_LENGTH` characters of its device's id; its name in a directory with no devices. */
export function environmentIdOf(c: Pick<TreeComputer, "name" | "device">): string {
  return c.device === undefined ? c.name : c.device.slice(0, ENVIRONMENT_ID_LENGTH).toLowerCase();
}

/** What an agent reads of a Windows environment's shell, in its listing and when it attaches there: Windows PowerShell by default
 *  (MOSS installs no Git Bash), Git Bash only by name. */
export const WINDOWS_SHELL_SHORT = `commands run in Windows PowerShell; shell "bash" runs Git Bash where it is installed; paths C:\\…`;
export const WINDOWS_SHELL_ATTACHED = `On Windows, commands run in Windows PowerShell 5.1 (join steps with ;, there is no &&); pass shell: "bash" to run one in Git Bash where Git for Windows is installed. Paths take C:\\….`;

/** The environments, this computer first and the others by name, each with its place in that list; then the phones that serve
 *  their browser (`phones`), by name. `attachedPhone`: the device of the phone the session is attached to, if any. */
export function environmentsOf(d: { directory: Pick<TreeDirectory, "self" | "get">; names(): readonly string[]; attachedTo?: string; phones?: readonly PhoneEnvironment[]; attachedPhone?: string }): KnownEnvironment[] {
  const self = d.directory.self();
  const ordered = [...new Set(d.names())].sort((a, b) => (a === self ? -1 : b === self ? 1 : a.localeCompare(b)));
  const computers = ordered.map((n, list_index): KnownEnvironment => {
    const c = d.directory.get(n);
    const name = c?.name ?? n;
    const kind: EnvironmentKind = c?.kind ?? "unknown";
    const os: EnvironmentOs = c?.os === "macos" || c?.os === "linux" || c?.os === "windows" ? c.os : "unknown";
    const selected = d.attachedPhone === undefined && d.attachedTo !== undefined && name === d.attachedTo;
    const status: EnvironmentStatus = c === undefined ? "unknown" : c.online !== true ? "offline" : selected ? "attached" : "online";
    const base = [name, osName(os === "unknown" ? undefined : os), kind === "unknown" ? undefined : kind].filter((x): x is string => x !== undefined).join(" · ");
    const description = os === "windows" ? `${base} · ${WINDOWS_SHELL_SHORT}` : base;
    return {
      entry: { environment_id: environmentIdOf({ name, ...(c?.device === undefined ? {} : { device: c.device }) }), name, description, kind, os, list_index, status, selected_for_turn: selected, session_start: name === self },
      device: c?.device?.toLowerCase(),
      aliases: c?.aliases ?? [],
    };
  });
  const taken = new Set(computers.map((e) => e.entry.name.toLowerCase()));
  const phones = [...(d.phones ?? [])].filter((p) => !taken.has(p.name.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));
  return [...computers, ...phones.map((p, i): KnownEnvironment => {
    const os: EnvironmentOs = p.os ?? "unknown";
    const selected = d.attachedPhone !== undefined && d.attachedPhone === p.device;
    const status: EnvironmentStatus = !p.online ? "offline" : selected ? "attached" : "online";
    return {
      entry: {
        environment_id: environmentIdOf({ name: p.name, device: p.device }), name: p.name,
        description: [p.name, osName(os === "unknown" ? undefined : os), `phone: the files of its MOSS folder${p.browser === false ? "" : " and MOSS's built-in browser"}, no shell, while its MOSS app is open`].filter((x): x is string => x !== undefined).join(" · "),
        kind: "phone", os, list_index: computers.length + i, status, selected_for_turn: selected, session_start: false,
      },
      device: p.device.toLowerCase(),
      aliases: p.alias === undefined ? [] : [p.alias],
    };
  })];
}

export type EnvironmentMatch = { found: KnownEnvironment } | { ambiguous: KnownEnvironment[] } | { none: true };

/** Which environment `wanted` names. Strict: exactly its environment_id or its full device id. Not strict: also a longer
 *  prefix of its device id (`ENVIRONMENT_ID_LENGTH` characters or more), or its name or an old name, in any case. One that
 *  fits two is ambiguous, never guessed. */
export function matchEnvironment(list: readonly KnownEnvironment[], wanted: string, strict: boolean): EnvironmentMatch {
  // As every list shows one, `Studio (3f9a21c4)`: its id decides.
  const w = (/^.+ \(([0-9a-f]{8,})\)$/i.exec(wanted.trim())?.[1] ?? wanted.trim()).toLowerCase();
  if (w === "") return { none: true };
  const fits = list.filter((e) => {
    if (e.entry.environment_id.toLowerCase() === w || e.device === w) return true;
    if (strict) return false;
    if (e.device !== undefined && w.length >= ENVIRONMENT_ID_LENGTH && e.device.startsWith(w)) return true;
    return e.entry.name.toLowerCase() === w || e.aliases.some((a) => a.toLowerCase() === w);
  });
  if (fits.length === 1) return { found: fits[0]! };
  if (fits.length > 1) return { ambiguous: fits };
  return { none: true };
}

/** `home/<id>/…` with the id an environment_id (or a longer prefix of its device's id) of exactly one environment that no name
 *  matches: the same path under that environment's name. Anything else is left as it is. */
export function withEnvironmentName(path: string, list: readonly KnownEnvironment[]): string {
  const m = /^home\/([^/\\]+)(?=[/\\]|$)/.exec(path);
  if (m === null) return path;
  const id = m[1]!;
  if (list.some((e) => e.entry.name.toLowerCase() === id.toLowerCase() || e.aliases.some((a) => a.toLowerCase() === id.toLowerCase()))) return path;
  const byId = list.filter((e) => e.entry.environment_id.toLowerCase() === id.toLowerCase() || (e.device !== undefined && id.length >= ENVIRONMENT_ID_LENGTH && e.device.startsWith(id.toLowerCase())));
  return byId.length === 1 ? `home/${byId[0]!.entry.name}${path.slice(m[0].length)}` : path;
}

/** Each environment by name and id, for a message that names them. */
const named = (list: readonly KnownEnvironment[]): string => list.map((e) => `${e.entry.name} (environment_id ${e.entry.environment_id}, list_index ${e.entry.list_index})`).join(", ");
/** Each environment that fits, with what tells it apart: its full id and its list_index (two that fit one start share their 8 characters). */
const namedApart = (list: readonly KnownEnvironment[]): string => list.map((e) => `${e.entry.name} (environment_id ${e.entry.environment_id}${e.device === undefined || e.device === e.entry.environment_id ? "" : `, full id ${e.device}`}, list_index ${e.entry.list_index})`).join(", ");

/** Fields as the plain text a model reads: one `key: value` line each, a list's items joined by commas. */
export function fieldsText(fields: Record<string, unknown>, indent = ""): string {
  return Object.entries(fields).map(([k, v]) => `${indent}${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("\n");
}

// ---- the tools ------------------------------------------------------------------------------------------------------------

export interface ComputerToolsDeps {
  router: TreeRouter;
  directory: Pick<TreeDirectory, "self" | "get">;
  /** The computers' names (`ComputerRegistry.list`). */
  names(): readonly string[];
  /** The person's phones that serve their browser, in memory (`TreeRouteDeps.phones`). */
  phones?(): readonly PhoneEnvironment[];
  /** `transfer_files` through the driver's door: this computer's judgement, the levels and the cards of any other call. */
  transfer(input: { from: string | string[]; to?: string; move?: boolean; delete?: true }, signal?: AbortSignal): Promise<{ text: string; isError: boolean }>;
  /** Whether `folder` (a tree path on `computer`) is a folder there: the reason it is not, or undefined. Asked before an attach
   *  that names a folder; never blocks the engine (the check is the tree's own asynchronous one). */
  checkFolder?(folder: string): Promise<string | undefined>;
  /** The session is a coding harness's (Codex, Claude Code, …), which has built-in tools of its own (shell, file reading and editing, search,
   *  images) that always act on this computer: its attach and detach results are their own text (`agents/bridge/attached.ts`), which never says
   *  that "file tools" act on the attached computer. */
  builtIns?: true;
  /** Told once a session attached (the driver keeps the book for the sessions it starts, and records the device). */
  attached?(computer: string, folder?: string): void | Promise<void>;
  /** How many tools `computer` has that this one doesn't (`tree/run-tool.ts`): the attach answer then says so in one line, and
   *  that the tool search finds them. In memory. */
  otherToolsOn?(computer: string): number;
}

const answer = (fields: Record<string, unknown>, isError: boolean, more?: string): CoreToolResult => ({
  text: more === undefined ? fieldsText(fields) : `${fieldsText(fields)}\n${more}`, isError, fields,
});

const PERSISTS = "The attach lasts across turns until attach_environment is called again, also to come back to this one.";
/** The standing sentence on where the built-in browser's tabs open (the attach answers, the tools' descriptions, the bots' own text).
 *  It names the browser, never the tool that drives it: a bot and an agent have that tool under different names. */
export const BROWSER_FOLLOWS_ATTACH = "MOSS's built-in browser opens a new tab on the environment you are attached to, and the tab stays there: to use it again later, attach to that environment again.";
/** What a phone is, where the environments are explained. */
export const PHONE_ENVIRONMENT = "A phone (kind phone) has one folder of files, MOSS, which the person sees in the phone's Files app: home/<Name>/… for Read, Write, Edit, Glob, Grep and transfer_files, attached to it or not. It has no shell and no apps for you (attach back for those), and all of it works only while its MOSS app is open. transfer_files with delete: true deletes a file there.";

/** What `computerTools` makes, by name: the approval check of a bot's calls knows them as MOSS's own (`CORE_TOOL_RULES`). */
export const COMPUTER_TOOL_NAMES = ["list_environments", "attach_environment", "transfer_files"] as const;

export function computerTools(d: ComputerToolsDeps): CoreToolDef[] {
  const self = () => d.directory.self();
  const list = () => environmentsOf({ directory: d.directory, names: d.names, attachedTo: d.router.attachedTo, ...(d.phones === undefined ? {} : { phones: d.phones() }), ...(d.router.attachedPhone === undefined ? {} : { attachedPhone: d.router.attachedPhone.device }) });
  const still = () => `Nothing changed: you are still attached to ${d.router.attachedTo}.`;
  const wrongCall = (message: string): CoreToolResult => ({ text: message, isError: true });
  const notFound = (message: string) => answer({ status: "not_found", message }, true);
  /** The one line an attach answer gains when that environment has tools this one lacks (appended; nothing earlier rewritten). */
  const toolsLine = (computer: string): string => {
    let n = 0;
    try { n = d.otherToolsOn?.(computer) ?? 0; } catch { n = 0; }
    const line = otherToolsLine(computer, n);
    return line === undefined ? "" : ` ${line}`;
  };
  const selfId = () => {
    const device = d.directory.get(self())?.device;
    return environmentIdOf({ name: self(), ...(device === undefined ? {} : { device }) });
  };
  return [
    {
      name: "list_environments",
      description: "Lists the environments you can work in: for each, its environment_id, name, kind (desktop, headless, phone), OS, whether it is online, which one your shell, your file tools and the built-in browser's new tabs act on now (selected_for_turn) and which one this session runs on (session_start). A phone has the files of its MOSS folder and, on an iPhone, MOSS's built-in browser; it is online only while its MOSS app is open.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      async run() {
        const environments = list().map((e) => e.entry);
        if (environments.length === 0) return { text: "No environments are known.", isError: false, fields: { environments } };
        // One line each: what the description says again and what is not so is left to the structured fields.
        const lines = environments.map(({ description, selected_for_turn, session_start, ...e }) => `- ${Object.entries({
          ...e, ...(selected_for_turn ? { selected_for_turn } : {}), ...(session_start ? { session_start } : {}),
          ...(e.os === "windows" ? { shell: WINDOWS_SHELL_SHORT } : {}),
        }).map(([k, v]) => `${k}: ${String(v)}`).join(" · ")}`);
        return {
          text: `environments:\n${lines.join("\n")}`,
          isError: false,
          fields: { environments },
        };
      },
    },
    {
      name: "attach_environment",
      description: `Attaches to an environment: from now on your shell commands and file tools act there, across turns, until you call attach_environment again (also to come back), and a path you give (/…, ~, C:\\… or a relative one) is that environment's. The files of the one this session runs on stay at home/<Name>/…, and the places MOSS named to you there (your scratch folder, memory, saved tool output, what the person sent) still open there. A relative path starts in the folder you attach to (its home folder unless you name one). ${BROWSER_FOLLOWS_ATTACH} ${PHONE_ENVIRONMENT} An offline environment can't be attached.`,
      inputSchema: {
        type: "object",
        properties: {
          environment_id: { type: "string", description: "The environment's environment_id from list_environments. Without strict_match, also a longer start of its id or its name." },
          list_index: { type: "integer", minimum: 0, description: "The environment's list_index from list_environments, instead of environment_id." },
          strict_match: { type: "boolean", description: "Match environment_id exactly (the 8-character id or the full id), never a name or a start of an id. False when left out." },
          folder: { type: "string", description: "Where your commands start there: a folder of that environment, home/<Name>/… or relative to its home folder. Its home folder when left out. Returning to the session environment keeps the current shell folder." },
        },
        additionalProperties: false,
      },
      async run(input) {
        const i = (input ?? {}) as { environment_id?: unknown; list_index?: unknown; strict_match?: unknown; folder?: unknown };
        const strict = i.strict_match === true;
        const all = list();
        if (i.environment_id === undefined && i.list_index === undefined) return wrongCall(`attach_environment takes environment_id or list_index (see list_environments). ${still()}`);
        let byId: KnownEnvironment | undefined;
        if (i.environment_id !== undefined) {
          if (typeof i.environment_id !== "string" || i.environment_id.trim() === "") return wrongCall(`environment_id is an environment's id from list_environments. ${still()}`);
          const m = matchEnvironment(all, i.environment_id, strict);
          if ("ambiguous" in m) return notFound(`${i.environment_id.trim()} fits ${m.ambiguous.length} environments: ${namedApart(m.ambiguous)}. Name one by its full id or its list_index. ${still()}`);
          if ("none" in m) return notFound(`No environment ${strict ? "has the environment_id" : "matches"} ${i.environment_id.trim()} (the environments: ${named(all)}).${strict ? " With strict_match only an environment_id counts, never a name." : ""} ${still()}`);
          byId = m.found;
        }
        let byIndex: KnownEnvironment | undefined;
        if (i.list_index !== undefined) {
          byIndex = typeof i.list_index === "number" && Number.isInteger(i.list_index) ? all[i.list_index] : undefined;
          if (byIndex === undefined) return notFound(`No environment has list_index ${String(i.list_index)} (the list goes from 0 to ${all.length - 1}). ${still()}`);
        }
        if (byId !== undefined && byIndex !== undefined && byId !== byIndex) return notFound(`environment_id ${String(i.environment_id)} is ${byId.entry.name} and list_index ${String(i.list_index)} is ${byIndex.entry.name}: name one. ${still()}`);
        const e = (byId ?? byIndex)!;
        const id = e.entry.environment_id;
        if (e.entry.kind === "phone") {
          const phone = d.phones?.().find((p) => p.device.toLowerCase() === e.device);
          if (phone === undefined) return notFound(`${e.entry.name} is no longer one of the environments. ${still()}`);
          if (!phone.online) return answer({ environment_id: id, status: "unavailable", reason: "offline", message: `${phone.name} is offline (its MOSS app isn't open and connected), so it can't be attached. ${still()}` }, true);
          if (i.folder !== undefined && i.folder !== "") return notFound(`folder is for a computer: on a phone, paths start in its MOSS folder. ${still()}`);
          d.router.attachPhone({ device: phone.device, name: phone.name });
          await d.attached?.(phone.name);
          const system = osName(phone.os);
          return answer({ environment_id: id, status: "attached", workspace_roots: [`home/${phone.name}`], persists_across_turns: true }, false,
            `Attached to ${phone.name} (a phone${system === undefined ? "" : `, ${system}`}): while its MOSS app is open, ${d.builtIns === true ? "apply_patch and view_image" : "your file tools"} act in its MOSS folder, home/${phone.name}/…${phone.browser === false ? "" : `, and a new tab of the built-in browser opens there (${PHONE_BROWSER_CLICKS})`}. It has no shell: for a command or an app, attach to ${selfId()} (${self()}, where this session runs).`);
        }
        const c = d.directory.get(e.entry.name);
        if (c === undefined) return notFound(`${e.entry.name} is no longer one of the environments. ${still()}`);
        if (c.online !== true) return answer({ environment_id: id, status: "unavailable", reason: "offline", message: `${c.name} is offline, so it can't be attached. ${still()}` }, true);
        let folder: string | undefined;
        const folderIn = i.folder;
        if (folderIn !== undefined && typeof folderIn !== "string") return notFound(`folder is a path in that environment. ${still()}`);
        if (c.name !== self() && folderIn) {
          const given = folderIn.replace(/\/+$/, "");
          const path = given === `home/${c.name}` || given.startsWith(`home/${c.name}/`) ? given : given.startsWith("home/") ? "" : `home/${c.name}/${given.replace(/^\.?\//, "")}`;
          if (path === "" || path.split("/").some((x) => x === "." || x === "..")) return notFound(`${folderIn} isn't a folder of ${c.name}: name it as home/${c.name}/… or relative to its home folder. ${still()}`);
          const why = await d.checkFolder?.(path);
          if (why !== undefined) return notFound(`${why} ${still()}`);
          folder = path;
        }
        const before = d.router.attachedTo;
        const fromPhone = d.router.attachedPhone !== undefined;
        d.router.attach(c.name, folder);
        // The runtime's lock key follows BEFORE this answers, so the calls after it get the new computer's key.
        await d.attached?.(c.name, folder);
        const system = osName(c.os);
        if (c.name === self()) {
          const homeNote = folderIn ? " Your shell stays in its current folder. Use the requested path in your command to work there, subject to this session's permissions." : "";
          const was = before === c.name ? "" : fromPhone ? ` New tabs of the built-in browser open here again; a tab on ${before} stays there.` : ` ${before}'s files are home/${before}/…, and a path you give is no longer ${before}'s.`;
          const back = { environment_id: id, status: "attached", workspace_roots: [`home/${c.name}`], persists_across_turns: true };
          if (d.builtIns === true) {
            return answer(back, false, `Attached to ${c.name} (where this session runs${system === undefined ? "" : `, ${system}`}). exec_command, apply_patch and view_image act here again, and a path you give them (/…, ~ or a relative one) is this environment's.${c.os === "windows" ? ` ${WINDOWS_SHELL_ATTACHED}` : ""}${homeNote}${was} ${DETACH_BUILTINS_CLAUSE} ${PERSISTS}`);
          }
          return answer(back, false,
            `Attached to ${c.name} (where this session runs${system === undefined ? "" : `, ${system}`}).${homeNote}${was}`);
        }
        const start = folder ?? `home/${c.name}`;
        const there = { environment_id: id, status: "attached", workspace_roots: [start], persists_across_turns: true };
        const folderHint = folder === undefined ? " To work in a specific folder, call attach_environment again with folder set to its path under this home folder. Write permissions still apply." : "";
        const winShell = c.os === "windows" ? ` ${WINDOWS_SHELL_ATTACHED}` : "";
        // A coding harness's own tools (shell, file reading and editing, search, images) stay where the session runs: its result names only this server's tools as acting there.
        if (d.builtIns === true) {
          return answer(there, false,
            `Attached to ${c.name}${system === undefined ? "" : ` (${system})`}. exec_command, apply_patch and view_image act on ${c.name} now, starting in ${start}${folder === undefined ? " (its home folder)" : ""}.${winShell} ${PERSISTS}\n`
            + `A path you give them (/…, ~, C:\\… or a relative one) is ${c.name}'s, outside its home folder too, judged there as a command there is: its rules and level apply. ${ATTACH_BUILTINS_CLAUSE} `
            + `To run exec_command, apply_patch or view_image on ${self()} for one call, pass environment_id: "${all.find((x) => x.entry.session_start)?.entry.environment_id ?? self()}"; transfer_files moves files between the two.${folderHint}${toolsLine(c.name)}`);
        }
        return answer(there, false,
          `Attached to ${c.name}${system === undefined ? "" : ` (${system})`}, starting in ${start}${folder === undefined ? " (its home folder)" : ""}. The files of ${self()}, where this session runs, are home/${self()}/….${winShell}${toolsLine(c.name)}`);
      },
    },
    {
      name: "transfer_files",
      description: "Copies (or, with move, moves) files or folders between environments, straight from one to the other: paths are home/<Name>/…, where <Name> is the environment's name or its environment_id (a relative path is the attached environment's). A folder goes whole. Nothing that is already there is overwritten: remove it first. Not for two paths in one environment: use cp or mv in your shell there. On a phone, which has no shell, it also moves and copies within its MOSS folder, and delete: true deletes what from names.",
      inputSchema: {
        type: "object",
        properties: {
          from: { description: "The path to copy, or a list of paths.", anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
          to: { type: "string", description: "The destination: a folder that is there (the files go inside it), or a path that is not there yet. Left out with delete." },
          move: { type: "boolean", description: "Move instead of copy: the source is removed once the files are there." },
          delete: { type: "boolean", description: "On a phone only: delete the files or folders in from. No to." },
        },
        required: ["from"], additionalProperties: false,
      },
      async run(input, extra) {
        const i = (input ?? {}) as { from?: unknown; to?: unknown; move?: unknown; delete?: unknown };
        const from = typeof i.from === "string" ? i.from : Array.isArray(i.from) && i.from.every((x) => typeof x === "string") ? (i.from as string[]) : undefined;
        const gone = i.delete === true;
        if (gone && (i.to !== undefined || i.move === true)) return { text: "transfer_files with delete takes from only.", isError: true };
        if (from === undefined || (!gone && typeof i.to !== "string")) return { text: "transfer_files takes from (a path, or a list of paths) and to (the destination).", isError: true };
        // A path may name its environment by environment_id: the same path under its name.
        const all = list();
        const named_ = (p: string) => withEnvironmentName(p, all);
        return d.transfer({ from: typeof from === "string" ? named_(from) : from.map(named_), ...(gone ? { delete: true as const } : { to: named_(i.to as string) }), ...(i.move === true ? { move: true } : {}) }, extra?.signal);
      },
    },
  ];
}
