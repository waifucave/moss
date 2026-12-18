// MOSS's own tools for an attached session (`route.ts`, `ShellMode`): `list_computers`, `attach_computer` and
// `transfer_files`, as core tools (`moss_core`, a `CoreToolDef` each). They exist only in attached mode; a by-folder session
// is taught `cd home/<Computer>/…` and `cp`/`mv` instead and is offered none of them.
//
// * `list_computers`: the person's computers, which are online, which one this session is attached to.
// * `attach_computer {computer}`: from now on Bash and the file tools act on that computer. An offline or unknown computer
//   fails at once and changes nothing. Attached to a computer that goes off later, a call answers `computer_offline`; the
//   session stays attached (no fall back to another computer).
// * `transfer_files {from, to, move?}`: files between computers by the direct path (`TreeTools.transferFiles`).
//
// Everything here reads memory only (the directory's view of each computer); nothing waits on a disk, a link or a process.
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { ATTACH_BUILTINS_CLAUSE, DETACH_BUILTINS_CLAUSE } from "../agents/bridge/attached";
import type { TreeRouter } from "./route";
import type { TreeDirectory } from "./tree";

/** The attached computer of each session, in memory: a session started from another (a side thread from its bot's
 *  conversation) begins on its parent's current computer; moving it afterwards never moves the parent. */
export class AttachmentBook {
  readonly #by = new Map<string, string>();
  set(session: string, computer: string): void {
    this.#by.set(session, computer);
  }
  get(session: string): string | undefined {
    return this.#by.get(session);
  }
  drop(session: string): void {
    this.#by.delete(session);
  }
}

/** What the runtime's script tool needs of the session's computers to key its lock (one per computer): the NAMES, lowercased.
 *  `localName` is the computer the session runs on, `attachedComputer` the one it acts on now (the same name when it is not
 *  attached elsewhere). The runtime computes its key as `lower(call.computer ?? attachedComputer ?? localName)`, where the
 *  call's own value is the per-call field as the model wrote it: a computer's name, or its environment id (the 8-character
 *  prefix of its paired device's id, the full id, or a longer prefix). That field is `computer` until the tools take the
 *  environment names, then `environment_id`. Routing uses device ids (`BotSessionDriver.computerFor`), never these. */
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

/** The input-schema fragment of the optional per-call `computer` field a MOSS tool that acts on a computer carries, and
 *  only when the person has two or more computers (with one there is nothing to choose). `{}` otherwise. The value is a
 *  computer's name; the door (`BotSessionDriver.dispatchRoutedCall`) resolves it to that computer before anything runs. */
export function computerField(names: readonly string[]): Record<string, unknown> {
  return names.length < 2 ? {} : {
    computer: { type: "string", description: `Run this call on this computer instead of the attached one, for this call only (${names.join(", ")}).` },
  };
}

export interface ComputerToolsDeps {
  router: TreeRouter;
  directory: Pick<TreeDirectory, "self" | "get">;
  /** The computers' names (`ComputerRegistry.list`). */
  names(): readonly string[];
  /** `transfer_files` through the driver's door: this computer's judgement, the levels and the cards of any other call. */
  transfer(input: { from: string | string[]; to: string; move?: boolean }, signal?: AbortSignal): Promise<{ text: string; isError: boolean }>;
  /** Whether `folder` (a tree path on `computer`) is a folder there: the reason it is not, or undefined. Asked before an attach
   *  that names a folder; never blocks the engine (the check is the tree's own asynchronous one). */
  checkFolder?(folder: string): Promise<string | undefined>;
  /** The session is a coding harness's (Codex, Claude Code, …), which has built-in tools of its own (shell, file reading and editing, search,
   *  images) that always act on this computer: its attach and detach results are their own text (`agents/bridge/attached.ts`), which never says
   *  that "file tools" act on the attached computer. */
  builtIns?: true;
  /** Told once a session attached (the driver keeps the book for the sessions it starts, and records the device). */
  attached?(computer: string, folder?: string): void | Promise<void>;
}

const text = (t: string, isError = false) => ({ text: t, isError });

const OS_NAMES: Record<string, string> = { macos: "macOS", linux: "Linux", windows: "Windows" };
const osName = (os: string | undefined): string | undefined => (os === undefined ? undefined : (OS_NAMES[os] ?? os));

export function computerTools(d: ComputerToolsDeps): CoreToolDef[] {
  const self = () => d.directory.self();
  return [
    {
      name: "list_computers",
      description: "Lists the user's computers: which are online, and which one you are attached to (your shell and file tools act there).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      readOnly: true,
      async run() {
        const at = d.router.attachedTo;
        // This computer first, the others by name.
        const ordered = [...d.names()].sort((a, b) => (a === self() ? -1 : b === self() ? 1 : a.localeCompare(b)));
        const lines = ordered.map((n) => {
          const c = d.directory.get(n);
          const name = c?.name ?? n;
          const tags = [name === self() ? "this computer" : "", name === at ? "attached" : "", c?.online === true ? "online" : "offline"].filter((x) => x !== "");
          return `${name} (${tags.join(", ")})`;
        });
        return text(lines.length === 0 ? "No computers are known." : lines.join("\n"));
      },
    },
    {
      name: "attach_computer",
      description: "Attaches to a computer: from now on your shell commands and file tools act there, until you attach to another, and a path you give (/…, ~, C:\\… or a relative one) is that computer's; this computer's own files stay at home/<This computer>/…, and the places MOSS named to you here (your scratch folder, memory, saved tool output, what the person sent) still open here. A relative path starts in the folder you attach to (its home folder unless you name one). An offline computer can't be attached.",
      inputSchema: {
        type: "object",
        properties: {
          computer: { type: "string", description: "The computer's name (see list_computers)." },
          folder: { type: "string", description: "Where your commands start there: a folder of that computer, home/<Computer>/… or relative to its home folder. Its home folder when left out." },
        },
        required: ["computer"], additionalProperties: false,
      },
      async run(input) {
        const wanted = (input as { computer?: unknown } | null)?.computer;
        const folderIn = (input as { folder?: unknown } | null)?.folder;
        if (typeof wanted !== "string" || wanted.trim() === "") return text("attach_computer takes the computer's name (see list_computers).", true);
        const c = d.directory.get(wanted.trim());
        if (c === undefined) return text(`No computer is called ${wanted.trim()} (the computers: ${d.names().join(", ")}). Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
        if (c.online !== true) return text(`computer_offline: ${c.name} is offline, so it can't be attached. Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
        let folder: string | undefined;
        if (folderIn !== undefined && folderIn !== "") {
          if (typeof folderIn !== "string") return text("folder is a path on that computer.", true);
          if (c.name === self()) return text(`folder is for another computer: on ${c.name} (this computer) your shell stays where it is. Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
          const given = folderIn.replace(/\/+$/, "");
          const path = given === `home/${c.name}` || given.startsWith(`home/${c.name}/`) ? given : given.startsWith("home/") ? "" : `home/${c.name}/${given.replace(/^\.?\//, "")}`;
          if (path === "" || path.split("/").some((x) => x === "." || x === "..") ) return text(`${folderIn} isn't a folder of ${c.name}: name it as home/${c.name}/… or relative to its home folder. Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
          const why = await d.checkFolder?.(path);
          if (why !== undefined) return text(`${why} Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
          folder = path;
        }
        const before = d.router.attachedTo;
        d.router.attach(c.name, folder);
        // The runtime's lock key follows BEFORE this answers, so the calls after it get the new computer's key.
        await d.attached?.(c.name, folder);
        const system = osName(c.os);
        if (c.name === self()) {
          const was = before === c.name ? "" : `\n${before}'s files are home/${before}/…, and a path you give is no longer ${before}'s.`;
          if (d.builtIns === true) return text(`Attached to ${c.name} (this computer${system === undefined ? "" : `, ${system}`}). exec_command, apply_patch and view_image act here again, and a path you give them (/…, ~ or a relative one) is this computer's.${was} ${DETACH_BUILTINS_CLAUSE}`);
          return text(`Attached to ${c.name} (this computer${system === undefined ? "" : `, ${system}`}). Your shell and file tools act here again, and a path you give (/…, ~ or a relative one) is this computer's.${was}`);
        }
        const start = folder ?? `home/${c.name}`;
        // A coding harness's own tools (shell, file reading and editing, search, images) stay on this computer: its result names only this server's tools as acting there.
        if (d.builtIns === true) {
          return text(
            `Attached to ${c.name}${system === undefined ? "" : ` (${system})`}. exec_command, apply_patch and view_image act on ${c.name} now, starting in ${start}${folder === undefined ? " (its home folder)" : ""}.\n`
            + `A path you give them (/…, ~, C:\\… or a relative one) is ${c.name}'s, outside its home folder too, judged there as a command there is: its rules and level apply. ${ATTACH_BUILTINS_CLAUSE} `
            + `To run exec_command, apply_patch or view_image on ${self()} for one call, pass computer: "${self()}"; transfer_files moves files between the two.`,
          );
        }
        return text(
          `Attached to ${c.name}${system === undefined ? "" : ` (${system})`}. Your shell commands run there, starting in ${start}${folder === undefined ? " (its home folder)" : ""}, and your file tools act there.\n`
          + `A path you give (/…, ~, C:\\… or a relative one) is ${c.name}'s; this computer's own files are home/${self()}/…, and the places MOSS named to you here (your scratch folder, your memory, saved tool output, what the person sent) still open here. Your file tools (Read, Write, Edit, Glob, Grep) take absolute paths on ${c.name} too (/etc/hosts, C:\\Users\\…), judged there as a command there is: its rules and level apply. transfer_files moves files between computers.`,
        );
      },
    },
    {
      name: "transfer_files",
      description: "Copies (or, with move, moves) files or folders between the user's computers, directly from one to the other: paths are home/<Computer>/… (a relative path is the attached computer's). A folder goes whole. Nothing that is already there is overwritten: remove it first. Not for two paths on one computer: use cp or mv in your shell there.",
      inputSchema: {
        type: "object",
        properties: {
          from: { description: "The path to copy, or a list of paths.", anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
          to: { type: "string", description: "The destination: a folder that is there (the files go inside it), or a path that is not there yet." },
          move: { type: "boolean", description: "Move instead of copy: the source is removed once the files are there." },
        },
        required: ["from", "to"], additionalProperties: false,
      },
      async run(input, extra) {
        const i = (input ?? {}) as { from?: unknown; to?: unknown; move?: unknown };
        const from = typeof i.from === "string" ? i.from : Array.isArray(i.from) && i.from.every((x) => typeof x === "string") ? (i.from as string[]) : undefined;
        if (from === undefined || typeof i.to !== "string") return text("transfer_files takes from (a path, or a list of paths) and to (the destination).", true);
        return d.transfer({ from, to: i.to, ...(i.move === true ? { move: true } : {}) }, extra?.signal);
      },
    },
  ];
}
