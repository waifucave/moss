// The terminal panel's shell on Windows, on a real pseudo-console (ConPTY) through moss-conpty (native/conpty), the helper
// shipped beside the engine. Bun has no PTY on Windows, so `tree/terminals.ts` starts the shell through this helper, which
// relays the console's bytes both ways in frames over its stdin and stdout (native/conpty/README.md, "The wire"):
//
//   to the helper    `d` + bytes (input)            `r` + u16 cols, u16 rows (resize)
//   from the helper  `R` + u32 pid (the shell started)   `D` + bytes (output)   `X` + u32 code (exited)   `E` + text (refused)
//
// each frame a big-endian u32 length and then that many bytes, the first the kind. The helper is found beside the
// engine's own executable (links resolved), never from the environment or the PATH, as the link sidecar is. This
// changes how the bytes travel, never who runs the shell or what it may touch: the shell is the one `userShell` names,
// with the environment and folder the terminal gives it, as on pipes.
import { realpathSync } from "node:fs";
import { win32 } from "node:path";
import { CONPTY_FILE } from "../bundled-identities";

/** The helper's file name (Windows only). */
export const CONPTY_BINARY_NAME = `${CONPTY_FILE}.exe`;

/** The helper beside the engine's executable, with the executable's links resolved first (`bundledLinkBinary`'s rule). */
export function bundledConptyBinary(execPath: string = process.execPath, realpath: (p: string) => string = realpathSync): string {
  return win32.join(win32.dirname(realpath(execPath)), CONPTY_BINARY_NAME);
}

/** The most one frame carries after its kind byte, both ways (the helper's `MAX_PAYLOAD`). */
export const CONPTY_PAYLOAD_MAX = 1 << 20;
/** What one input frame carries at most: a long paste goes as several. */
const INPUT_CHUNK = 64 * 1024;
/** The largest console size (a COORD's i16). */
const DIMENSION_MAX = 32767;
/** How long the helper has to start the shell before the terminal falls back to pipes. */
export const CONPTY_READY_MS = 15_000;

const K_DATA_IN = 0x64; // d
const K_RESIZE = 0x72; // r
const K_READY = 0x52; // R
const K_DATA_OUT = 0x44; // D
const K_EXIT = 0x58; // X
const K_REFUSED = 0x45; // E

function frame(kind: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  new DataView(out.buffer).setUint32(0, payload.length + 1);
  out[4] = kind;
  out.set(payload, 5);
  return out;
}

const dimension = (n: number): number => Math.min(DIMENSION_MAX, Math.max(1, Math.floor(Number.isFinite(n) ? n : 1)));

/** The typed or pasted bytes as input frames, at most `INPUT_CHUNK` each (UTF-8 as it is: a character split between two
 *  frames is joined again on the console's input pipe). */
export function inputFrames(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += INPUT_CHUNK) out.push(frame(K_DATA_IN, bytes.subarray(at, at + INPUT_CHUNK)));
  return out;
}

export function resizeFrame(cols: number, rows: number): Uint8Array {
  const p = new Uint8Array(4);
  const v = new DataView(p.buffer);
  v.setUint16(0, dimension(cols));
  v.setUint16(2, dimension(rows));
  return frame(K_RESIZE, p);
}

export type HelperFrame =
  | { kind: "ready"; pid: number }
  | { kind: "data"; bytes: Uint8Array }
  | { kind: "exit"; code: number }
  | { kind: "refused"; reason: string };

/** Reads the helper's frames out of its stdout's chunks. A frame it would never send (a length out of bounds, an unknown
 *  kind, a ready or exit of the wrong size) throws: the terminal then ends the helper. */
export class HelperFrames {
  // The chunks not yet read, kept as they came: each byte is copied once, when its frame is whole (no growing buffer
  // copied on every chunk).
  #parts: Uint8Array[] = [];
  #size = 0;

  /** The next `n` bytes (`n` <= `#size`), taken out of the parts when `take`, else only looked at. */
  #read(n: number, take: boolean): Uint8Array {
    const out = new Uint8Array(n);
    let got = 0;
    let i = 0;
    while (got < n) {
      const part = this.#parts[i]!;
      const use = Math.min(part.length, n - got);
      out.set(part.subarray(0, use), got);
      got += use;
      if (!take) i++;
      else if (use === part.length) this.#parts.shift();
      else this.#parts[0] = part.subarray(use);
    }
    if (take) this.#size -= n;
    return out;
  }

  push(chunk: Uint8Array): HelperFrame[] {
    if (chunk.length > 0) {
      this.#parts.push(chunk);
      this.#size += chunk.length;
    }
    const out: HelperFrame[] = [];
    while (this.#size >= 4) {
      const len = new DataView(this.#read(4, false).buffer).getUint32(0);
      if (len === 0 || len > CONPTY_PAYLOAD_MAX + 1) throw new Error(`moss-conpty sent a frame of ${len} bytes`);
      if (this.#size < 4 + len) break;
      const whole = this.#read(4 + len, true);
      const kind = whole[4]!;
      const payload = whole.subarray(5);
      if (kind === K_DATA_OUT) out.push({ kind: "data", bytes: payload });
      else if ((kind === K_READY || kind === K_EXIT) && payload.length === 4) {
        const n = new DataView(whole.buffer, 5, 4).getUint32(0);
        out.push(kind === K_READY ? { kind: "ready", pid: n } : { kind: "exit", code: n });
      } else if (kind === K_REFUSED) out.push({ kind: "refused", reason: new TextDecoder().decode(payload).slice(0, 500) });
      else throw new Error(`moss-conpty sent a frame of kind ${kind}`);
    }
    return out;
  }
}

/** A path the helper takes as the shell: absolute from a drive or a share (the helper refuses anything else). */
export function isAbsoluteProgram(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\");
}

/** The helper's argv: the size, the folder, then the shell's own argv after `--`. */
export function conptyArgv(binary: string, cmd: readonly string[], cwd: string, size: { cols: number; rows: number }): string[] {
  return [binary, "--cols", String(dimension(size.cols)), "--rows", String(dimension(size.rows)), "--cwd", cwd, "--", ...cmd];
}

export interface ShellPort {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

export interface ConptyStart {
  binary: string;
  /** The shell's argv, its program an absolute path. */
  cmd: readonly string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
  onData(text: string): void;
  /** The shell ended (its exit code), or the helper did (null). Called once, never after `onFallback`. */
  onExit(code: number | null): void;
  /** The helper couldn't start the shell: `reason`, and what was written meanwhile and the last size asked for, for the
   *  terminal to start the shell some other way. Called at most once, and only before the shell started. */
  onFallback(reason: string, pending: string[], size: { cols: number; rows: number }): void;
  readyMs?: number;
}

/** Starts the shell on a pseudo-console through the helper. What is written before the shell started waits, and goes to
 *  the fallback if it never does. */
export function startConpty(o: ConptyStart): ShellPort {
  type Proc = { stdin: { write(b: Uint8Array): unknown; flush(): unknown; end(): unknown }; stdout: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void };
  let phase: "starting" | "ready" | "ended" = "starting";
  let pending: string[] = [];
  let size = { cols: o.cols, rows: o.rows };
  let resized = false;
  let refusedWhy: string | undefined;
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const fallback = (reason: string) => {
    if (phase !== "starting") return;
    phase = "ended";
    clearTimeout(timer);
    const was = pending;
    pending = [];
    o.onFallback(reason, was, size);
  };
  const end = (code: number | null) => {
    if (phase === "ended") return;
    phase = "ended";
    clearTimeout(timer);
    o.onExit(code);
  };
  let proc: Proc;
  try {
    proc = Bun.spawn(conptyArgv(o.binary, o.cmd, o.cwd, size), {
      cwd: o.cwd, env: o.env, stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true,
    }) as unknown as Proc;
  } catch (e) {
    // Called at once: the terminal's port is the fallback's from the start.
    phase = "ended";
    o.onFallback(`moss-conpty didn't start: ${(e as Error).message}`, [], size);
    return { write: () => {}, resize: () => {}, close: () => {} };
  }
  const send = (bytes: Uint8Array) => {
    try {
      proc.stdin.write(bytes);
      void Promise.resolve(proc.stdin.flush()).catch(() => {});
    } catch {
      // the helper is gone; its exit is reported when its process ends
    }
  };
  const timer = setTimeout(() => {
    if (phase !== "starting") return;
    proc.kill();
    fallback(`moss-conpty didn't start the shell within ${Math.round((o.readyMs ?? CONPTY_READY_MS) / 1000)} s`);
  }, o.readyMs ?? CONPTY_READY_MS);
  (timer as { unref?: () => void }).unref?.();
  let exitCode: number | undefined;
  void (async () => {
    const frames = new HelperFrames();
    try {
      for await (const chunk of proc.stdout) {
        for (const f of frames.push(chunk)) {
          if (f.kind === "ready" && phase === "starting") {
            phase = "ready";
            clearTimeout(timer);
            for (const d of pending) for (const b of inputFrames(enc.encode(d))) send(b);
            pending = [];
            if (resized) send(resizeFrame(size.cols, size.rows));
          } else if (f.kind === "data" && phase === "ready") {
            const text = dec.decode(f.bytes, { stream: true });
            if (text) o.onData(text);
          } else if (f.kind === "exit") exitCode = f.code;
          else if (f.kind === "refused") refusedWhy = f.reason;
        }
      }
    } catch {
      // a frame the helper never sends: it is ended, and its exit decides below
      proc.kill();
    }
    const status = await proc.exited;
    if (phase === "starting") fallback(refusedWhy ? `moss-conpty refused: ${refusedWhy}` : `moss-conpty ended before the shell started (exit ${status})`);
    else {
      const tail = dec.decode();
      if (tail && phase === "ready") o.onData(tail);
      end(exitCode ?? null);
    }
  })();
  return {
    write: (d) => {
      if (phase === "starting") pending.push(d);
      else if (phase === "ready") for (const b of inputFrames(enc.encode(d))) send(b);
    },
    resize: (c, r) => {
      size = { cols: c, rows: r };
      resized = true;
      if (phase === "ready") send(resizeFrame(c, r));
    },
    close: () => {
      // Ending the helper closes the job that holds the shell's whole process tree, so every process of it ends.
      if (phase === "starting") {
        phase = "ended";
        clearTimeout(timer);
        proc.kill();
        o.onExit(null);
        return;
      }
      proc.kill();
    },
  };
}
