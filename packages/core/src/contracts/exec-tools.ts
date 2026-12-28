// MOSS's exec tools for a coding harness's session: `exec_command`, `write_stdin` and `apply_patch`, ONE implementation
// (G4's `MossExecTools`, E1d), which the bridge's tool group calls and nothing else reimplements: no second patch parser and
// no second process table.
//
// The implementation is `exec-tools/` (E1d): a command run on this computer goes through MOSS's fenced spawn in the session's
// folder; a command run on an attached computer goes through THE DOOR (`tree/door.ts`) as `tool.run` with `tool.input`
// (`ExecSession.attached.start`); a patch is the agent runtime's `applyPatchOps` over this computer's files or the door's tree
// files (`ExecSession.attached.files`). Nothing here judges: the group (`agents/bridge/group.ts`) judges before it calls.
import type { RoutedCall, RoutedFiles, RoutedOutcome, RoutedStart } from "../tree/door";

/** The session a call is for, and where it acts. */
export interface ExecSession {
  /** Resolve local tree paths with the session router before the patch starts. */
  localPatchPath?(path: string): string;
  /** MOSS's session id. */
  id: string;
  /** The session's folder on this computer (a real path): where a run here starts, and what a relative path means here. */
  folder: string;
  /** Present while the call acts on another computer: that computer, the folder a command starts in there (a tree path), and how to
   *  reach it through the door (the same door a MOSS Code or bot call meets). Absent: this computer. */
  attached?: {
    computer: string;
    folder: string;
    /** One call, run to its end (a one-shot call through the door). */
    run(call: RoutedCall, signal: AbortSignal): Promise<RoutedOutcome>;
    /** A Bash call that stays open: its output as it comes, its input fed, and how it ended (`TreeDoor.startRoutedCall`). `signal`
     *  aborted cancels the command there. */
    start(call: RoutedCall, opts: { onOutput(chunk: Uint8Array, stream: "stdout" | "stderr"): void; signal: AbortSignal }): Promise<RoutedStart>;
    /** The files of that computer for a patch (`TreeDoor.patchFiles`): through the tree, so its holder's own fence and cards apply. */
    files(callId: string, signal: AbortSignal): Promise<RoutedFiles>;
  };
}

/** `exec_command`'s input (Codex's shape: the command, where, how long to wait for output). */
export interface ExecCommandInput {
  cmd: string;
  /** Optional lifetime in milliseconds, independent of yield_time_ms. */
  timeout?: number;
  workdir?: string;
  /** "bash" or "powershell" (Windows only: a command on macOS or Linux that asks for it is refused). On Windows Windows PowerShell runs a
   *  command unless this asks for bash, which runs Git Bash where it is installed and is answered in one line where it isn't. A named
   *  shell goes with a command to another computer; with none, a Windows environment runs it in PowerShell, a Mac or Linux one in its own. */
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
  /** End the command's input after `chars` (so a command like `sort` or `cat` can finish); a later write is refused. */
  eof?: boolean;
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
  /** Stops every command of a MOSS session, here and on other computers (a cancel through the door). The bridge calls it when the
   *  harness session ends, and for every session when the engine shuts down. Never throws. */
  close(sessionId: string): Promise<void>;
}
