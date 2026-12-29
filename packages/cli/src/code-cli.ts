// `moss code` (spec §9.3 "The user can also start a coding agent directly from the app or the CLI"): starts a coding
// session the user drives, with no bot, through the daemon's `agent.start` over the v1 `cli` connection (lane K's method, packages/core/src/agents/
// rpc.ts). Owner: lane K, which the controller cleared for this one command in packages/cli.
//
//   moss code [folder] --backend <id> [--model <m>] [--effort <e>] [--computer <Name>] [-p <prompt>]
//
// The folder is a folder-tree path (`home/<Computer>/…`) or a local folder inside the user's home, the current one by
// default; a local folder becomes `home/<Computer>/<path under the home>`, so the CLI needs this computer's name in
// the tree (`--computer`, or `MOSS_COMPUTER`). The daemon checks the rest: the backend, the root's fence, and the
// user's OK for an agent with no sandbox MOSS counts on.
import { homedir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";

export const CODE_USAGE = "usage: moss code [folder] --backend <id> [--model <m>] [--effort <e>] [--computer <Name>] [-p <prompt>]";

export interface CodeArgs {
  folder?: string;
  backend: string;
  model?: string;
  effort?: string;
  computer?: string;
  prompt?: string;
}

const COMPUTER_NAME_RE = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

export function parseCodeArgs(argv: readonly string[]): { kind: "ok"; args: CodeArgs } | { kind: "usage"; message: string } {
  const out: Partial<CodeArgs> = {};
  const flags: Record<string, keyof CodeArgs> = { "--backend": "backend", "--model": "model", "--effort": "effort", "--computer": "computer", "-p": "prompt", "--prompt": "prompt" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const key = flags[a];
    if (key) {
      const v = argv[i + 1];
      if (v === undefined || v === "") return { kind: "usage", message: `${a} needs a value\n${CODE_USAGE}` };
      out[key] = v;
      i++;
    } else if (a.startsWith("-")) {
      return { kind: "usage", message: `unknown option ${a}\n${CODE_USAGE}` };
    } else if (out.folder === undefined) {
      out.folder = a;
    } else {
      return { kind: "usage", message: `one folder only\n${CODE_USAGE}` };
    }
  }
  if (!out.backend) return { kind: "usage", message: `name the agent with --backend, like moss-code\n${CODE_USAGE}` };
  return { kind: "ok", args: out as CodeArgs };
}

/** The session's root as a folder-tree path. */
export function treeRootOf(folder: string | undefined, o: { cwd: string; home: string; computer?: string }): { ok: true; root: string; computer?: string } | { ok: false; message: string } {
  if (folder !== undefined && /^(home|bots)\//.test(folder)) {
    const name = /^home\/([^/]+)/.exec(folder)?.[1];
    return { ok: true, root: folder.replace(/\/+$/, ""), ...(name ? { computer: name } : {}) };
  }
  if (!o.computer) return { ok: false, message: "name this environment as the folder tree does, with --computer <Name> (or MOSS_COMPUTER)" };
  if (!COMPUTER_NAME_RE.test(o.computer)) return { ok: false, message: `${o.computer} isn't an environment name (letters, digits and hyphens)` };
  const abs = resolve(o.cwd, folder ?? ".");
  const rel = relative(o.home, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) return { ok: false, message: `${abs} isn't inside your home folder, so it has no place in the folder tree` };
  const parts = rel === "" ? [] : rel.split(sep);
  return { ok: true, root: ["home", o.computer, ...parts].join("/"), computer: o.computer };
}

export interface CodeDeps {
  /** One request over the engine's v1 socket as a `cli` client (`agent.start` exists only in v1's method table). */
  call(method: string, params?: unknown): Promise<unknown>;
  log(line: string): void;
  error(line: string): void;
  cwd?: string;
  home?: string;
  env?: Record<string, string | undefined>;
}

/** The agents a person can start, after a refusal of the one named; nothing where the engine can't say. */
export async function choices(message: string, call: (method: string, params?: unknown) => Promise<unknown>): Promise<string> {
  if (!/no agent backend named|not an agent a person opens/.test(message)) return "";
  try {
    const { backends } = await call("agent.backends", {}) as { backends: { id: string; userStartable: boolean }[] };
    const names = backends.filter((b) => b.userStartable).map((b) => b.id);
    return names.length > 0 ? `. Choose one of ${names.join(", ")}` : "";
  } catch { return ""; }
}

/** Runs `moss code`; resolves with the exit code. */
export async function runCodeCommand(argv: readonly string[], deps: CodeDeps): Promise<number> {
  const parsed = parseCodeArgs(argv);
  if (parsed.kind === "usage") {
    deps.error(parsed.message);
    return 1;
  }
  const a = parsed.args;
  const computer = a.computer ?? (deps.env ?? process.env)["MOSS_COMPUTER"];
  const root = treeRootOf(a.folder, { cwd: deps.cwd ?? process.cwd(), home: deps.home ?? homedir(), ...(computer ? { computer } : {}) });
  if (!root.ok) {
    deps.error(root.message);
    return 1;
  }
  const on = computer ?? root.computer;
  if (!on) {
    deps.error("name the environment to run on with --computer <Name>");
    return 1;
  }
  try {
    const r = (await deps.call("agent.start", {
      backend: a.backend, computer: on, root: root.root,
      ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}), ...(a.prompt ? { prompt: a.prompt } : {}),
    })) as { session?: string };
    deps.log(`Started coding session ${r.session ?? "?"} (${a.backend}) in ${root.root}.`);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    deps.error(`moss code: ${message}${await choices(message, deps.call)}`);
    return 1;
  }
}
