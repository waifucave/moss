// The two measurements' pure parts: reading a captured request for where a tool group sits (A), and the scripted calls
// and the attribution of exec-server calls to them (B). Measurement only.
import type { CapturedRequest, DeclaredTool, Reply, Script, ScriptedCall } from "./fake-responses";
import type { ExecLogEntry } from "./exec-stand-in";

export interface Placement {
  /** Top-level declared entries that belong to the server: `name` for a function, `group/tool` inside a namespace. */
  topLevel: string[];
  /** The exec tool's definition names the server's tools (`tools.mcp__<server>__<tool>`): nested inside exec. */
  nestedInExec: boolean;
  /** The text around the first mention in exec's definition (cut), for the record. */
  execMention?: string;
  /** Every top-level declared name, for reading the rest. */
  declared: string[];
}

export function placementOf(tools: DeclaredTool[], server: string): Placement {
  const topLevel: string[] = [];
  for (const t of tools) {
    if (t.name !== "exec" && t.name.includes(server)) topLevel.push(t.name);
    for (const inner of t.tools ?? []) if (t.name.includes(server) || inner.includes(server)) topLevel.push(`${t.name}/${inner}`);
  }
  let execMention: string | undefined;
  for (const t of tools) {
    if (t.name !== "exec" || !t.description) continue;
    const at = t.description.indexOf(server);
    if (at >= 0) { execMention = t.description.slice(Math.max(0, at - 40), at + 120); break; }
  }
  return { topLevel, nestedInExec: execMention !== undefined, ...(execMention ? { execMention } : {}), declared: tools.map((t) => (t.tools ? `${t.name}{${t.tools.length}}` : t.name)) };
}

/** Which of the three places the group is in, from a placement. */
export function verdictOf(p: Placement): "top-level" | "nested-only" | "both" | "absent" {
  const top = p.topLevel.length > 0;
  return top && p.nestedInExec ? "both" : top ? "top-level" : p.nestedInExec ? "nested-only" : "absent";
}

const find = (tools: DeclaredTool[], name: string): DeclaredTool | undefined => tools.find((t) => t.name === name && t.type !== "namespace");

export interface Step {
  label: string;
  tool: string;
  /** The exec-server methods that mean this step went through it. */
  methods: RegExp;
  call(t: DeclaredTool, req: CapturedRequest): ScriptedCall;
}

/** The scripted calls for (B), in order; a step whose tool the request doesn't declare is left out (and said so). */
export function stepsOf(ws: string, sep: "/" | "\\" = "/"): Step[] {
  const p = (name: string) => `${ws}${sep}${name}`;
  const fn = (label: string, name: string, args: unknown): ScriptedCall => ({ type: "function_call", name, arguments: JSON.stringify(args), label });
  const patch = "*** Begin Patch\n*** Add File: patched.txt\n+patched\n*** End Patch\n";
  return [
    { label: "exec_command", tool: "exec_command", methods: /^process\//, call: () => fn("exec_command", "exec_command", { cmd: `node "${p("mark.js")}" "${p("cmd_marker")}"` }) },
    { label: "exec_command (long)", tool: "exec_command", methods: /^process\//, call: () => fn("exec_command (long)", "exec_command", { cmd: `node -e "setTimeout(()=>console.log('late'),2500)"`, yield_time_ms: 200 }) },
    { label: "write_stdin", tool: "write_stdin", methods: /^process\//, call: (_t, req) => fn("write_stdin", "write_stdin", { session_id: Number(/session[_ ]?id\D{0,6}(\d+)/i.exec(req.lastOutput ?? "")?.[1] ?? 1000), chars: "", yield_time_ms: 4000 }) },
    { label: "apply_patch", tool: "apply_patch", methods: /^fs\//, call: (t) => t.type === "custom" ? { type: "custom_tool_call", name: "apply_patch", input: patch, label: "apply_patch" } : fn("apply_patch", "apply_patch", { input: patch }) },
    { label: "view_image", tool: "view_image", methods: /^fs\//, call: () => fn("view_image", "view_image", { path: p("pic.png") }) },
    { label: "read_file", tool: "read_file", methods: /^fs\//, call: () => fn("read_file", "read_file", { file_path: p("note.txt") }) },
    { label: "list_dir", tool: "list_dir", methods: /^fs\//, call: () => fn("list_dir", "list_dir", { dir_path: ws }) },
  ];
}

export interface Served { label: string; at: number }

/** The script for (B): the nth request (n tool outputs in) gets the nth applicable step, then the closing text. */
export function rerouteScript(ws: string, sep: "/" | "\\", served: Served[]): Script {
  const steps = stepsOf(ws, sep);
  return (req: CapturedRequest): Reply => {
    const here = steps.filter((s) => find(req.tools, s.tool) !== undefined);
    const s = here[req.outputs];
    if (s === undefined) return { kind: "text", text: "done" };
    const call = s.call(find(req.tools, s.tool)!, req);
    served.push({ label: s.label, at: req.at });
    return { kind: "call", call };
  };
}

export interface StepResult {
  label: string;
  /** Exec-server methods seen between this call and the next. */
  execServerMethods: string[];
  /** The tool's answer to the model (cut). */
  answer?: string;
}

/** Each served step's exec-server methods (by the time window to the next step) and the answer the next request carried. */
export function attribute(served: Served[], log: ExecLogEntry[], end: number, answers: string[]): StepResult[] {
  return served.map((s, i) => {
    const to = served[i + 1]?.at ?? end;
    const methods = log.filter((e) => e.dir === "c2s" && e.method !== undefined && e.at >= s.at && e.at < to).map((e) => e.method!);
    return { label: s.label, execServerMethods: [...new Set(methods)], ...(answers[i] !== undefined ? { answer: answers[i] } : {}) };
  });
}

/** The tools Codex declared that run on an environment, for the record. */
export const ENV_TOOLS = ["exec_command", "write_stdin", "apply_patch", "view_image", "read_file", "list_dir"] as const;
