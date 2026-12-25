// The folder a command starts in, from the hook that sees it (the runtime's `tool_cwd`: where an earlier `cd` left the shell) to the check that judges the call, for
// the agents whose request in between carries only the call (`agents/manager.ts` `#permission`). By session and call, taken once.
import { isAbsolute, relative, resolve } from "node:path";

const starts = new Map<string, string>();
const keyOf = (session: string, call: string): string => `${session}\0${call}`;

export function noteCommandStart(session: string, call: string | undefined, cwd: unknown): void {
  if (call === undefined || call === "" || typeof cwd !== "string" || cwd === "") return;
  // A call that never reached its check (cancelled in between) leaves its entry: the oldest go.
  if (starts.size >= 1_000) for (const k of [...starts.keys()].slice(0, 500)) starts.delete(k);
  starts.set(keyOf(session, call), cwd);
}

export function takeCommandStart(session: string, call: string): string | undefined {
  const k = keyOf(session, call), cwd = starts.get(k);
  starts.delete(k);
  return cwd;
}

const FILE_PATH_KEYS = ["file_path", "path", "notebook_path"] as const;
/** The hook answer that sends a call of an agent with no sandbox, at a level that judges risk (`fence/open-level.ts`), through the check whatever the runtime would
 *  let through by itself: every command (its start folder noted for the check), and a file tool on a path outside the agent's folder. None for any other call. */
export function judgedAsk(raw: unknown, session: string, root: string): { hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "ask"; permissionDecisionReason: string } } | undefined {
  const call = raw as { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown; tool_cwd?: unknown };
  const answer = { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: "ask" as const, permissionDecisionReason: "MOSS looks at this before it runs." } };
  if (call.tool_name === "Bash" || call.tool_name === "PowerShell" || call.tool_name === "Monitor") {
    noteCommandStart(session, typeof call.tool_use_id === "string" ? call.tool_use_id : undefined, call.tool_cwd);
    return answer;
  }
  if (typeof call.tool_name !== "string" || !["Read", "Grep", "Glob", "Write", "Edit", "MultiEdit", "NotebookEdit"].includes(call.tool_name)) return undefined;
  const input = (call.tool_input ?? {}) as Record<string, unknown>;
  const outside = FILE_PATH_KEYS.some((k) => {
    const p = input[k];
    if (typeof p !== "string" || p === "") return false;
    const rel = relative(root, resolve(root, p));
    return p.startsWith("~") || rel.startsWith("..") || isAbsolute(rel);
  });
  return outside ? answer : undefined;
}
