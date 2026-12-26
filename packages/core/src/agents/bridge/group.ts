// THE GROUP: the one set of MOSS tools every coding harness (Codex, Claude Code and the rest) is fed beside what the bridge holds
// (SendMessage, ListSessions, Glossary), under the same names whichever harness it is:
//
//   list_environments, attach_environment, exec_command, write_stdin, apply_patch, view_image, transfer_files
//
// Each acts on the computer the session is attached to (this computer when it is not, in the session's folder) and says so in its
// description. There is ONE implementation of each:
//   * exec_command, write_stdin and apply_patch are `MossExecTools` (contracts/exec-tools.ts): one process table, one patch parser;
//     a run on an attached computer goes through the door (`tree/door.ts`), a run here through the runtime's shell-task kit.
//   * list_environments, attach_environment and transfer_files are the tools the bots and MOSS Code have (`tree/computer-tools.ts`).
//   * view_image reads a picture through the door on the attached computer, as a Read of a picture does, or this computer's file.
// The group exists only for a session recorded as attached (`shellMode`): by folder, a harness is fed none of it.
//
// JUDGED as any MOSS tool in the session: each call goes to `judge` (the daemon's bot approval check: the session's level, MOSS's
// cards, the read rules, the key files) before it runs; at fully automatic nothing asks. The harness does not ask a second time:
// the bridge's tools are answered by MOSS's own broker without a card (rule 2), and Codex's entry is `approve`
// (`bridge/attached.ts`).
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import type { ToolDisplay } from "@waifucave/moss-protocol";
import type { ExecSession, MossExecTools } from "../../contracts/exec-tools";
import { IMAGE_MIME, VIEW_IMAGE_MAX } from "../../tree/door";
import type { AgentRouting } from "../moss-code/routing";
import type { BridgeToolDef } from "./tools";

export const GROUP_TOOLS = ["list_environments", "attach_environment", "exec_command", "write_stdin", "apply_patch", "view_image", "transfer_files"] as const;
export type GroupToolName = (typeof GROUP_TOOLS)[number];

/** The short description of each tool: what it does and which computer it acts on. */
export const GROUP_DESCRIPTIONS: Readonly<Record<GroupToolName, string>> = {
  list_environments: "Lists the user's environments: each one's environment_id, name, kind, os, list_index, whether it is online, which one you are attached to and which one this session runs on.",
  attach_environment: "Attaches this session to an environment (environment_id or list_index): exec_command, apply_patch, view_image and your paths act there across turns, until you call attach_environment again. Attach where this session runs to detach.",
  exec_command: "Runs a command in the environment you are attached to (where this session runs when you are not), in its working folder. `environment_id` runs this one call elsewhere; the attachment stays.",
  write_stdin: "Sends input to a command exec_command left running, in the environment it runs in, or reads its new output.",
  apply_patch: "Applies a patch to files in the environment you are attached to (where this session runs when you are not). Its paths are that environment's, outside its home too. `environment_id` patches elsewhere for this one call; the attachment stays.",
  view_image: "Shows a picture file from the environment you are attached to (where this session runs when you are not). `environment_id` is for this one call; the attachment stays.",
  transfer_files: "Copies or moves files between the user's environments, straight from one to the other; a folder goes whole and nothing already there is overwritten. On a phone it also moves and copies within its MOSS folder, and delete: true deletes what from names.",
};

const ENVIRONMENT_ARG = { type: "string", description: "Act in this environment (its environment_id, from list_environments) for this call only; the session stays attached where it is." };

const SCHEMAS: Readonly<Record<"exec_command" | "write_stdin" | "apply_patch" | "view_image", Record<string, unknown>>> = {
  exec_command: {
    type: "object",
    properties: {
      cmd: { type: "string", description: "The shell command to run." },
      timeout: { type: "number", description: "Command time limit in milliseconds, up to 2 hours. Omit for no limit." },
      environment_id: ENVIRONMENT_ARG,
      workdir: { type: "string", description: "The folder to run it in (a folder of the environment it runs in); the working folder when left out." },
      shell: { type: "string", enum: ["bash", "powershell"], description: "The shell. On Windows Windows PowerShell unless bash is named (Git Bash, where Git for Windows is installed); on macOS and Linux bash, and powershell is refused." },
      tty: { type: "boolean", description: "Run it in a terminal." },
      yield_time_ms: { type: "number", description: "How long to wait for output before answering with what there is." },
      max_output_tokens: { type: "number", description: "The most output to return." },
    },
    required: ["cmd"], additionalProperties: false,
  },
  write_stdin: {
    type: "object",
    properties: {
      session_id: { type: "number", description: "The running command's session id, from exec_command." },
      chars: { type: "string", description: "What to write to its input; empty to only read new output." },
      eof: { type: "boolean", description: "End its input after chars, so a command that reads until the end of its input (sort, cat) can finish." },
      yield_time_ms: { type: "number", description: "How long to wait for output before answering with what there is." },
      max_output_tokens: { type: "number", description: "The most output to return." },
    },
    required: ["session_id"], additionalProperties: false,
  },
  apply_patch: {
    type: "object",
    properties: { input: { type: "string", description: "The whole patch, from *** Begin Patch to *** End Patch." }, environment_id: ENVIRONMENT_ARG },
    required: ["input"], additionalProperties: false,
  },
  view_image: {
    type: "object",
    properties: { path: { type: "string", description: "The picture's path (png, jpg, gif, webp or bmp)." }, environment_id: ENVIRONMENT_ARG },
    required: ["path"], additionalProperties: false,
  },
};

/** The bots' approval check for a call of a group tool, as the daemon gives it (`BridgeToolSource.judge`). */
export type GroupJudge = (call: { served: string; input: Record<string, unknown>; callId: string; /** Where a command starts on this computer. */ cwd?: string }) => Promise<{ allowed: true } | { allowed: false; message: string }>;

export interface GroupOptions {
  /** MOSS's session id. */
  session: string;
  /** The session's folder on this computer. */
  folder: string;
  routing: AgentRouting;
  /** This computer's name. */
  self: string;
  /** Where a picture of another computer is copied to, here (the session's folder of copies, an engine-owned place). */
  copiesDir: string;
  /** Where the whole of an output longer than `OUTPUT_LIMIT` is saved, here (an engine-owned place). */
  spillDir: string;
  /** G4's exec tools. Without them the group has no exec_command, write_stdin or apply_patch. */
  exec?: MossExecTools;
  judge: GroupJudge;
  /** The system a command here runs on (default: this one's): on Windows an exec_command here is judged as PowerShell unless it
   *  names bash. */
  platform?: NodeJS.Platform;
}

/** The most characters of one result the model is given; a longer one is cut, saved whole, and the file named, as the runtime does
 *  for a tool's long output. Codex's own cut (`CODEX_OUTPUT_TOKEN_LIMIT`) is set above it so that it never cuts a second time. */
export const OUTPUT_LIMIT = 100_000;
export type GroupResult = { content: unknown[]; isError: boolean; display?: ToolDisplay };
const text = (t: string, isError = false): GroupResult => ({ content: [{ type: "text", text: t }], isError });

export class HarnessGroup {
  readonly #o: GroupOptions;

  constructor(o: GroupOptions) {
    this.#o = o;
  }

  /** The tools offered: all seven, or the four that don't run commands where no exec tools are given. All preloaded. */
  defs(): BridgeToolDef[] {
    const own = new Map(this.#o.routing.tools.map((t) => [t.name, t]));
    const out: BridgeToolDef[] = [];
    for (const name of GROUP_TOOLS) {
      const exec = name === "exec_command" || name === "write_stdin" || name === "apply_patch";
      if (exec && this.#o.exec === undefined) continue;
      const schema = exec || name === "view_image" ? SCHEMAS[name as keyof typeof SCHEMAS] : own.get(name)?.inputSchema;
      if (schema === undefined) continue;
      out.push({ name, description: GROUP_DESCRIPTIONS[name], inputSchema: schema, preload: true });
    }
    return out;
  }

  has(tool: string): boolean {
    return (GROUP_TOOLS as readonly string[]).includes(tool) && this.defs().some((d) => d.name === tool);
  }

  /** The computer a call acts on now when that is another one (its name), for the guard and the person's view; undefined: this one. */
  attachedElsewhere(): string | undefined {
    return this.#o.routing.attached()?.computer;
  }

  /** The person's choice of computer: the same state `attach_environment` sets. */
  attach(computer: string, folder?: string): void {
    this.#o.routing.attach(computer, folder);
  }

  /** The session as the exec tools take it. */
  execSession(computer?: string): ExecSession {
    const door = this.#o.routing.door;
    // A call's own `computer` is for that call alone: another computer is reached through the door, this computer's own name is here.
    const a = computer === undefined || computer === "" ? this.#o.routing.attached() : computer === this.#o.self ? undefined : { computer, folder: `home/${computer}` };
    return {
      id: this.#o.session, folder: this.#o.folder,
      ...(a === undefined ? {} : {
        attached: {
          computer: a.computer, folder: a.folder,
          run: (call, signal) => door.dispatchRoutedCall({ ...call, ...(computer === undefined || computer === "" ? {} : { environment_id: computer }) }, signal),
          start: (call, opts) => door.startRoutedCall({ ...call, ...(computer === undefined || computer === "" ? {} : { environment_id: computer }) }, opts),
          files: (callId, signal) => door.patchFiles({ callId, computer: a.computer, folder: a.folder }, signal),
        },
      }),
    };
  }

  /** One call: judged, run on the computer it names (the attached one, or this call's `computer`), its text bounded, and, when it
   *  worked, what the conversation shows of it (the computer and the command or file, beside the call). */
  async call(tool: string, input: Record<string, unknown>, ctx: { callId: string; signal: AbortSignal }): Promise<GroupResult> {
    const r = await this.#run(tool, input, ctx);
    const content = await Promise.all(r.content.map(async (c) => {
      const t = c as { type?: string; text?: string };
      return t.type === "text" && typeof t.text === "string" ? { ...t, text: await this.#bounded(t.text, ctx.callId) } : c;
    }));
    // A failed attach names no computer (it changed nothing); any other failed call still says where it was meant to act.
    const display = r.isError && tool === "attach_environment" ? undefined : this.#display(tool, input);
    return { content, isError: r.isError, ...(display === undefined ? {} : { display }) };
  }

  /** The tool an exec_command call is judged as: `PowerShell` for a command that runs in PowerShell on this Windows computer (no shell
   *  named, or powershell), else `Bash`. */
  #shellHere(input: Record<string, unknown>): "Bash" | "PowerShell" {
    if ((this.#o.platform ?? process.platform) !== "win32") return "Bash";
    const own = this.#callComputer(input);
    if (typeof own === "object") return "Bash";
    const here = own === undefined ? this.#o.routing.attached() === undefined : own === this.#o.self;
    const named = input["shell"];
    const shell = typeof named === "string" ? named.trim().toLowerCase() : "";
    return here && shell !== "bash" ? "PowerShell" : "Bash";
  }

  /** The computer a call acts on: its own `environment_id`, else the attached one, else this one. */
  #where(input: Record<string, unknown>): string {
    const own = this.#callComputer(input);
    return (typeof own === "string" ? own : undefined) ?? this.#o.routing.attached()?.computer ?? this.#o.self;
  }

  /** A call's own `environment_id` as the computer's name (an id, a unique prefix or a name); `{ refused }` when it fits two. */
  #callComputer(input: Record<string, unknown>): string | undefined | { refused: string } {
    const id = input["environment_id"];
    if (typeof id !== "string" || id === "") return undefined;
    const m = this.#o.routing.door.environmentNameOf(id);
    return "name" in m ? m.name : m;
  }

  #display(tool: string, input: Record<string, unknown>): ToolDisplay | undefined {
    const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
    const label = clip(this.#where(input), 40);
    switch (tool) {
      case "exec_command": return { kind: "command", label, value: clip(String(input["cmd"] ?? "").split("\n")[0]!.trim() || "command", 120) };
      case "apply_patch": return { kind: "edit", label, value: "files patched" };
      case "view_image": return { kind: "image", label, value: clip(String(input["path"] ?? "picture"), 120) };
      case "transfer_files": return { kind: "transfer", label, value: clip(input["delete"] === true ? `${String(input["from"] ?? "")} deleted` : `${String(input["from"] ?? "")} → ${String(input["to"] ?? "")}`, 120) };
      case "attach_environment": return { kind: "computer", label: "attached", value: clip(String(input["environment_id"] ?? input["list_index"] ?? "environment"), 120) };
      default: return undefined;
    }
  }

  /** A result past `OUTPUT_LIMIT`: its head, a note, and where the whole is saved (here, never on the engine's main thread). */
  async #bounded(t: string, callId: string): Promise<string> {
    if (t.length <= OUTPUT_LIMIT) return t;
    const file = join(this.#o.spillDir, `${callId.replace(/[^A-Za-z0-9_-]/g, "_")}.txt`);
    try {
      await mkdir(this.#o.spillDir, { recursive: true });
      await writeFile(file, t, { mode: 0o600 });
    } catch {
      return `${t.slice(0, OUTPUT_LIMIT)}\n… (cut at ${OUTPUT_LIMIT} of ${t.length} characters; the rest couldn't be saved)`;
    }
    return `${t.slice(0, OUTPUT_LIMIT)}\n… (cut at ${OUTPUT_LIMIT} of ${t.length} characters; the whole output is saved at ${file})`;
  }

  async #run(tool: string, input: Record<string, unknown>, ctx: { callId: string; signal: AbortSignal }): Promise<GroupResult> {
    const exec = this.#o.exec;
    // A phone has no shell: a command there answers one line, before any check or card. A patch and a picture are its MOSS folder's.
    if (tool === "exec_command") {
      const own = input["environment_id"];
      const line = this.#o.routing.door.phoneLineFor(typeof own === "string" && own !== "" ? own : undefined);
      if (line !== undefined) return text(line, true);
    }
    switch (tool) {
      case "exec_command": {
        if (exec === undefined) return text("exec_command isn't available here.", true);
        // Judged as the shell it runs in here: on Windows PowerShell unless bash is named (exec-tools' own default), so its rule
        // and its card are PowerShell's; elsewhere, and for another computer (whose holder judges it again there), Bash.
        const verdict = await this.#judge(this.#shellHere(input), { command: typeof input["cmd"] === "string" ? input["cmd"] : "" }, ctx.callId,
          this.#where(input) !== this.#o.self ? undefined : typeof input["workdir"] === "string" && input["workdir"] !== "" ? resolve(this.#o.folder, input["workdir"]) : this.#o.folder);
        if (verdict !== undefined) return verdict;
        const where = this.#callComputer(input);
        if (typeof where === "object") return text(where.refused, true);
        return asResult(await exec.exec_command(this.execSession(where), withoutEnvironment(input) as never, ctx.signal));
      }
      case "write_stdin": {
        if (exec === undefined) return text("write_stdin isn't available here.", true);
        return asResult(await exec.write_stdin(this.execSession(), input as never, ctx.signal));
      }
      case "apply_patch": {
        if (exec === undefined) return text("apply_patch isn't available here.", true);
        const verdict = await this.#judge("apply_patch", input, ctx.callId);
        if (verdict !== undefined) return verdict;
        const where = this.#callComputer(input);
        if (typeof where === "object") return text(where.refused, true);
        return asResult(await exec.apply_patch(this.execSession(where), withoutEnvironment(input) as never, ctx.signal));
      }
      case "view_image": {
        const where = this.#callComputer(input);
        if (typeof where === "object") return text(where.refused, true);
        return this.#viewImage(typeof input["path"] === "string" ? input["path"] : "", where, ctx);
      }
      case "list_environments":
      case "attach_environment":
      case "transfer_files": {
        const own = this.#o.routing.tools.find((t) => t.name === tool);
        if (own === undefined) return text(`${tool} isn't available here.`, true);
        const verdict = await this.#judge(tool, input, ctx.callId);
        if (verdict !== undefined) return verdict;
        const r = await own.run(input, { signal: ctx.signal });
        return text(r.text, r.isError);
      }
      default:
        return text(`unknown tool: ${tool}`, true);
    }
  }

  async #judge(served: string, input: Record<string, unknown>, callId: string, cwd?: string): Promise<GroupResult | undefined> {
    const v = await this.#o.judge({ served, input, callId, ...(cwd === undefined ? {} : { cwd }) });
    return v.allowed ? undefined : text(v.message, true);
  }

  /** A picture: through the door on the attached computer (its holder judges), else this computer's own file (judged here as a Read:
   *  the read rules and the key files), read without blocking and no larger than `VIEW_IMAGE_MAX`. */
  async #viewImage(path: string, computer: string | undefined, ctx: { callId: string; signal: AbortSignal }): Promise<GroupResult> {
    if (path === "") return text("view_image takes a path.", true);
    const got = await this.#o.routing.door.readPicture(path, ctx.signal, computer);
    if (got.kind === "error") return text(got.text, true);
    if (got.kind === "image") {
      // A model that calls our tools from inside its own script gets text only: the picture is also copied here, and its path said.
      const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
      const file = join(this.#o.copiesDir, `${ctx.callId.replace(/[^A-Za-z0-9_-]/g, "_")}${ext}`);
      let line = `${path} on ${got.computer}.`;
      try {
        await mkdir(this.#o.copiesDir, { recursive: true });
        await writeFile(file, Buffer.from(got.data, "base64"), { mode: 0o600 });
        line = `${path} on ${got.computer}. A copy is at ${file}: open it with your own image tool.`;
      } catch { /* the picture itself still goes in the result */ }
      return { content: [{ type: "text", text: line }, { type: "image", data: got.data, mimeType: got.mimeType }], isError: false };
    }
    const real = isAbsolute(got.path) ? got.path : join(this.#o.folder, got.path);
    const verdict = await this.#judge("Read", { file_path: real }, ctx.callId);
    if (verdict !== undefined) return verdict;
    const ext = real.slice(real.lastIndexOf(".")).toLowerCase();
    const mimeType = IMAGE_MIME[ext];
    if (mimeType === undefined) return text(`${path} isn't a picture view_image can show (${Object.keys(IMAGE_MIME).join(", ")})`, true);
    try {
      const st = await stat(real);
      if (!st.isFile()) return text(`${path} isn't a file.`, true);
      if (st.size > VIEW_IMAGE_MAX) return text(`${path} is ${st.size} bytes, past the ${VIEW_IMAGE_MAX} view_image shows.`, true);
      return { content: [{ type: "text", text: `${path} where this session runs` }, { type: "image", data: (await readFile(real)).toString("base64"), mimeType }], isError: false };
    } catch (e) {
      return text(`${path}: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }
}

/** A call's input without its `environment_id`: the exec tools take where it runs from the session they are given. */
function withoutEnvironment(input: Record<string, unknown>): Record<string, unknown> {
  const { environment_id: _drop, ...rest } = input;
  return rest;
}

function asResult(r: { text: string; isError: boolean }): GroupResult {
  return text(r.text, r.isError);
}
