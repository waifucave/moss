// The terminal panel's props: a terminal over a PTY feed. The feed's shape is a request to lane B (a
// `terminal` capability beside `files`, with an OK that says it runs commands on a computer, and input
// that counts only from real key presses, like a send): the core runs the PTY on the chosen computer
// (lane J) and hands the view its output as text with styles. Until B pins it, the host passes the
// output it has (`chunks`) and gets the user's keys (`onInput`) and pastes (`onPaste`) apart. The terminal
// is a code session's only: a bot's tab never shows it.
import type { ReactNode } from "react";
import type { TerminalChunk } from "@waifucave/moss-plugin-sdk/terminal-screen";
import type { Platform } from "./keys";

/** A run of output in one style. ANSI colours arrive already parsed into these. */
export type { TerminalChunk };

export interface TerminalTab {
  id: string;
  title: string;
  /** The process ended; its output stays. */
  exited?: { code: number };
  /** Its shell runs on pipes, without a console (Windows without its pseudo-console helper): the panel says so once. */
  pipes?: boolean;
}

export interface TerminalPanelProps {
  /** A line of the host's under the terminal (another one couldn't be opened). */
  note?: ReactNode;
  tabs: TerminalTab[];
  active: string;
  /** The active terminal's output so far. */
  chunks: TerminalChunk[];
  /** The terminal's environment, while it can't be reached. */
  away?: string;
  /** When the person asked to type in it (ms): it takes the cursor, as if pressed. */
  typeAsk?: number;
  /** What the user typed, key by key, as the bytes a terminal sends (`\r` for Enter, `\x03` for Ctrl+C). */
  onInput?: (data: string) => void;
  /** What the user pasted, whole: the host brackets it for the shell, and asks before a paste of several
   *  lines runs. Without it, a paste does nothing. */
  onPaste?: (text: string) => void;
  /** The trusted input event itself, a key press the terminal sends or a paste (lane B's `TerminalApi.input`): the
   *  app's runtime derives the bytes from it, so nothing the component makes up reaches the shell. When this is
   *  given, `onInput` and `onPaste` aren't called. */
  onEvent?: (event: KeyboardEvent | ClipboardEvent) => void;
  /** Which keys paste: ⌘V on macOS, Ctrl+V and Ctrl+Shift+V elsewhere. The platform it runs on when absent. */
  platform?: Platform;
}

/** The tabs, in the panel's header. */
export interface TerminalTabsProps {
  tabs: TerminalTab[];
  active: string;
  onSelect?: (id: string) => void;
  onNew?: () => void;
  onClose?: (id: string) => void;
}
