// MOSS's exec tools for a coding harness's session: `exec_command`, `write_stdin` and `apply_patch`, ONE implementation
// (G4's `MossExecTools`, E1d), which the bridge's tool group calls and nothing else reimplements: no second patch parser and
// no second process table.
//
// THIS FILE IS A TYPED STUB written ahead of E1d: the shapes below are what the bridge needs from it, and G4 sends the exact types
// when E1d starts. Underneath, a run on this computer uses the runtime's shell-task kit with MOSS's fenced spawner in the
// session's folder; a run on an attached computer goes through THE DOOR (`tree/door.ts`) as `tool.run` with `tool.input`
// (`ExecSession.attached.run`).
import type { RoutedCall, RoutedOutcome } from "../tree/door";

/** The session a call is for, and where it acts. */
export interface ExecSession {
  /** MOSS's session id. */
  id: string;
  /** The session's folder on this computer (a real path): where a run here starts, and what a relative path means here. */
  folder: string;
  /** Present while the session is attached to another computer: that computer, the folder a command starts in there (a tree
   *  path), and how to run a call there through the door (the same door a MOSS Code or bot call meets). Absent: this computer. */
  attached?: {
    computer: string;
    folder: string;
    run(call: RoutedCall, signal: AbortSignal): Promise<RoutedOutcome>;
  };
}

/** `exec_command`'s input (Codex's shape: the command, where, how long to wait for output). */
export interface ExecCommandInput {
  cmd: string;
  workdir?: string;
  shell?: string;
  tty?: boolean;
  login?: boolean;
  yield_time_ms?: number;
  max_output_tokens?: number;
}

/** `write_stdin`'s input: more input for (or a look at) a command `exec_command` left running. */
export interface WriteStdinInput {
  session_id: number | string;
  chars?: string;
  yield_time_ms?: number;
  max_output_tokens?: number;
}

/** `apply_patch`'s input: the patch text (Codex's `*** Begin Patch` format), applied where the session acts. */
export interface ApplyPatchInput {
  input: string;
}

/** What a tool answers: the text the model reads, and whether it is an error. */
export interface ExecToolResult {
  text: string;
  isError: boolean;
}

export interface MossExecTools {
  exec_command(session: ExecSession, input: ExecCommandInput, signal: AbortSignal): Promise<ExecToolResult>;
  write_stdin(session: ExecSession, input: WriteStdinInput, signal: AbortSignal): Promise<ExecToolResult>;
  apply_patch(session: ExecSession, input: ApplyPatchInput, signal: AbortSignal): Promise<ExecToolResult>;
}
