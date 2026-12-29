// The hidden prompt a key is typed at: nothing typed is shown, and nothing half typed is ever handed on.

/** What is read from: `process.stdin`, or a test's. */
export interface SecretInput extends AsyncIterable<unknown> {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?(on: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
}

export interface SecretIo {
  stdin: SecretInput;
  /** Writes the question, on stderr. */
  ask(text: string): void;
  /** Ends the prompt's line. */
  endLine(): void;
  /** Ctrl+C. */
  interrupted(): never;
}

const PROCESS: SecretIo = {
  stdin: process.stdin as unknown as SecretInput,
  ask: (text) => { process.stderr.write(text); },
  endLine: () => { process.stdout.write("\n"); },
  interrupted: () => process.exit(130),
};

/** The line typed; "" when nothing was, and when Ctrl+D or the terminal's end cancelled it. */
export async function readSecret(promptText: string, io: SecretIo = PROCESS): Promise<string> {
  const { stdin } = io;
  if (stdin.isTTY) io.ask(promptText);
  const wasRaw = stdin.isRaw;
  if (stdin.isTTY) stdin.setRawMode?.(true);
  stdin.resume();
  let buf = "";
  try {
    for await (const chunk of stdin) {
      const s = typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
      for (const ch of s) {
        if (ch === "\r" || ch === "\n") { io.endLine(); return buf; }
        if (ch === "\x03") { io.endLine(); io.interrupted(); }
        if (ch === "\x04") { io.endLine(); return ""; } // Ctrl+D cancels: what was typed so far is not a whole key
        if (ch === "\x7f" || ch === "\b") { if (buf.length) { buf = buf.slice(0, -1); } continue; }
        buf += ch;
      }
    }
    return stdin.isTTY ? "" : buf;
  } finally {
    if (stdin.isTTY) stdin.setRawMode?.(wasRaw ?? false);
    stdin.pause();
  }
}
