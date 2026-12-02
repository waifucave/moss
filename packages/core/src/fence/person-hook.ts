// MOSS's own check of the person's read rules in front of a session's file tools: a `PreToolUse` hook that refuses a Read,
// Glob, Grep or NotebookRead of a ruled-out place in plain words (`personReadFileRefusal`, the one judge), WITHOUT relying on
// the runtime's own rule matcher. The runtime's managed rules stay behind it (a second layer on macOS and Linux). Every
// bot-side session kind carries it: the bot's own session (`driver.ts`, in its file fence), its in-process agents
// (`subagent-backend.ts`) and MOSS Code (`agents/moss-code/backend.ts`). It fails closed: a call it can't judge is refused.
import type { HookCallbackMatcher } from "@waifucave/clover-agent-sdk";
import { personReadFileRefusal, type PersonReadRules } from "./person-reads";

export function personReadHook(reads: (() => PersonReadRules | undefined) | undefined, cwd: string, os?: "macos" | "linux" | "windows"): HookCallbackMatcher[] {
  if (reads === undefined) return [];
  return [{
    failClosed: true,
    hooks: [async (input) => {
      const call = input as { tool_name?: unknown; tool_input?: unknown };
      let why: string | undefined;
      try {
        const rules = reads();
        why = rules === undefined || !Array.isArray(rules.held) || typeof call.tool_name !== "string" ? undefined : personReadFileRefusal(call.tool_name, call.tool_input, rules, { cwd, userHome: rules.userHome, ...(os === undefined ? {} : { os }) });
      } catch {
        why = "the person's read rules could not be checked, so this read was not run";
      }
      return why === undefined ? {} : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } };
    }],
  }];
}
