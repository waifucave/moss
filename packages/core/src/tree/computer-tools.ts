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
  /** Told once a session attached (the driver keeps the book for the sessions it starts). */
  attached?(computer: string): void;
}

const text = (t: string, isError = false) => ({ text: t, isError });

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
      description: "Attaches to a computer: from now on your shell commands and file tools act there, until you attach to another. Its files are home/<Computer>/…; a relative path is its home folder's. An offline computer can't be attached.",
      inputSchema: { type: "object", properties: { computer: { type: "string", description: "The computer's name (see list_computers)." } }, required: ["computer"], additionalProperties: false },
      async run(input) {
        const wanted = (input as { computer?: unknown } | null)?.computer;
        if (typeof wanted !== "string" || wanted.trim() === "") return text("attach_computer takes the computer's name (see list_computers).", true);
        const c = d.directory.get(wanted.trim());
        if (c === undefined) return text(`No computer is called ${wanted.trim()} (the computers: ${d.names().join(", ")}). Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
        if (c.online !== true) return text(`computer_offline: ${c.name} is offline, so it can't be attached. Nothing changed: you are still attached to ${d.router.attachedTo}.`, true);
        d.router.attach(c.name);
        d.attached?.(c.name);
        return text(c.name === self()
          ? `Attached to ${c.name} (this computer). Your shell and file tools act here again.`
          : `Attached to ${c.name}. Your shell commands run there, starting in home/${c.name} (its home folder), and your file tools act there; a relative path is that folder's. Use transfer_files to move files between computers.`);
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
