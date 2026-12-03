// MOSS's own check of the person's read rules in front of a session's file tools: a `PreToolUse` hook that refuses a Read,
// Glob, Grep or NotebookRead of a ruled-out place in plain words (`personReadFileRefusal`, the one judge), WITHOUT relying on
// the runtime's own rule matcher. The runtime's managed rules stay behind it (a second layer on macOS and Linux). Every
// bot-side session kind carries it: the bot's own session (`driver.ts`, in its file fence), its in-process agents
// (`subagent-backend.ts`) and MOSS Code (`agents/moss-code/backend.ts`). It fails closed: a call it can't judge is refused.
import type { HookCallbackMatcher } from "@waifucave/clover-agent-sdk";
import { fenceSearchOutput, type FileFence } from "../runtime-sdk/turn-loop/file-fence";
import { personReadDenied, personReadFileRefusal, personReadJudges, type PersonReadRules } from "./person-reads";

export function personReadHook(reads: (() => PersonReadRules | undefined) | undefined, cwd: string, os?: "macos" | "linux" | "windows"): HookCallbackMatcher[] {
  if (reads === undefined) return [];
  return [{
    failClosed: true,
    hooks: [async (input) => {
      const call = input as { tool_name?: unknown; tool_input?: unknown };
      let why: string | undefined;
      try {
        const rules = reads();
        if (rules === undefined || typeof call.tool_name !== "string") why = undefined;
        // A rules object that is no list of rules can't be judged: the read is refused, never let through.
        else if (!Array.isArray(rules.held)) why = personReadJudges(call.tool_name) ? "the person's read rules were not in a form MOSS can check, so this read was not run" : undefined;
        else why = personReadFileRefusal(call.tool_name, call.tool_input, rules, { cwd, userHome: rules.userHome, ...(os === undefined ? {} : { os }) });
      } catch {
        why = "the person's read rules could not be checked, so this read was not run";
      }
      return why === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
    }],
  }];
}

/** The other half, after a call: a Glob or Grep result drops every hit the person's read rules rule out (a search from ABOVE a
 *  ruled-out place), by MOSS's own check and on every system, whatever the runtime's matcher did. It is `fenceSearchOutput`, the
 *  filter the bot's own session runs, with the rules as its extra test. A reader that fails hides every hit. */
export function personSearchHook(reads: (() => PersonReadRules | undefined) | undefined, home: string, cwd: string, os?: "macos" | "linux" | "windows"): HookCallbackMatcher[] {
  if (reads === undefined) return [];
  return [{
    hooks: [async (input) => {
      const call = input as { tool_name?: unknown; tool_input?: unknown; tool_response?: unknown };
      if (call.tool_name !== "Glob" && call.tool_name !== "Grep") return {};
      let out: string | undefined;
      try {
        const rules = reads();
        if (rules === undefined || !Array.isArray(rules.held) || rules.held.every((h) => h.path === "")) return {};
        const fence: FileFence = { check: () => ({ allowed: true }), home, userHome: rules.userHome, ...(os === undefined ? {} : { os }) };
        const hidden = (p: string): boolean => personReadDenied(p, rules, { userHome: rules.userHome, ...(os === undefined ? {} : { os }) }) !== undefined;
        out = fenceSearchOutput(call.tool_name, call.tool_response, fence, cwd, call.tool_input, hidden);
      } catch {
        out = "The search's result could not be checked against the person's read rules, so it is not shown.";
      }
      return out === undefined ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: out } };
    }],
  }];
}
