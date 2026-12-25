// The terminal panel's backend (B's `terminal.*`; controller ruling R4): the user's shell on any of their computers,
// in a folder of the tree, behind the fence of the computer that holds it. This computer's own terminals are PTYs here
// (`Bun.Terminal`; on Windows, where Bun has no PTY, a pseudo-console through moss-conpty, the helper beside the engine:
// `tree/conpty.ts`; without it, a shell on pipes). Another computer's are opened over the link (`terminal.open` and its
// siblings as peer calls), and their output streams back as `terminal_output`.
//
// * What reaches a terminal is the user's: the UI runtime passes a write only from a real key press or paste in the
//   terminal's own component (lane E). A paste goes whole, wrapped in bracketed-paste markers when the program asked
//   for them (`ESC[?2004h`), and a paste of more than one line waits for the user's OK first (a `confirm` card through
//   the approval broker: `tree/paste-card.ts`). It is never dropped silently: a no, or a computer that can't ask yet,
//   refuses the write with the reason, which the panel shows.
// * Another computer can't prove a write is the user's (review N2), so opening a terminal for a peer is judged like a
//   command, at the stricter of the holder's level and the call's: below `automatic` it takes the user's signed answer
//   bound to that open (`terminal.open` with its folder). A dropped link closes the peer's terminals, as ssh does.
import { z } from "zod";
import { FencingToken, Level, SessionId, SignedCardAnswer, TerminalId, TreePath, type Caller, type TurnOrigin } from "@waifucave/moss-protocol";
import { checkActFence, fenceParam, type ActFence } from "./fencing";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { LocalHolder } from "./holder";
import { existsSync } from "node:fs";
import { hostOs } from "./names";
import { offlineAs } from "./remote";
import { judgePeer, withAnswer, type AnswerAsker, type Answers } from "./judge";
import { bundledConptyBinary, isAbsoluteProgram, startConpty, type ShellPort } from "./conpty";

export interface TerminalOutput {
  terminalId: string;
  data: string;
  exited?: { code: number | null };
  /** The shell runs on pipes, without a console (Windows without moss-conpty): on a frame of its own when that is known,
   *  then on every frame after it. */
  pipes?: true;
}

/** The most one write carries (B's `TERMINAL_WRITE_MAX`). */
export const TERMINAL_WRITE_MAX = 1_000_000;
const BRACKET_ON = "\u001b[?2004h";
const BRACKET_OFF = "\u001b[?2004l";

/** How a shell starts in a folder: the user's own login shell by default. */
export type ShellLauncher = (cwd: string) => { cmd: string[]; env: Record<string, string> };

/** What starts a terminal's shell on Windows, like Windows Terminal and VS Code: PowerShell 7 (`pwsh.exe` on the PATH) when there is one, else the
 *  Windows PowerShell that ships with the system, each with `-NoLogo`, and cmd.exe only when neither exists. The lookups are seams for the tests. */
export function windowsShell(env: Record<string, string>, look: { which(name: string): string | null; exists(path: string): boolean } = { which: (n) => Bun.which(n), exists: (p) => existsSync(p) }): string[] {
  const seven = look.which("pwsh.exe");
  if (seven) return [seven, "-NoLogo"];
  const system = `${env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
  if (look.exists(system)) return [system, "-NoLogo"];
  return [env.ComSpec ?? "cmd.exe"];
}

/** What a shell on PIPES (Windows without its pseudo-console helper) reads as Enter: a line ends at `\n`, so the Enter key's `\r` (which a PTY turns into a line
 *  end) is sent as `\n`; a `\r\n` already there stays one line end, never two. Without it PowerShell echoes the typed line and waits
 *  for a terminator that never comes (browser and browser-host acceptance rows on Windows). */
export function pipeEnter(data: string): string {
  return data.replace(/\r\n?/g, "\n");
}

export function userShell(cwd: string): { cmd: string[]; env: Record<string, string> } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.PWD = cwd;
  env.TERM = "xterm-256color";
  if (hostOs() === "windows") return { cmd: windowsShell(env), env };
  return { cmd: [env.SHELL ?? "/bin/sh", "-l"], env };
}

interface Open {
  id: string;
  /** The device that opened it over the link, or null for this computer's own app. */
  device: string | null;
  /** The session it belongs to; only that session on that device writes to it (R4). */
  session: string | undefined;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
  bracketed: boolean;
  /** Aborted when the terminal ends (closed, its shell exited, its device's link lost): takes down its paste cards. */
  ended?: AbortController;
  /** The paste cards waiting for this terminal, each with its own abort, by the caller's paste id when it gave one. */
  pastes?: Map<string | symbol, AbortController>;
  /** Paste ids cancelled before their write arrived (a cancel can overtake its write on the link), the last few. */
  cancelled?: string[];
}

/** Who a terminal is for: the device that opened it (null for this computer's own app) and its session. */
export interface Owner {
  device: string | null;
  session?: string | undefined;
}
const HERE: Owner = { device: null };
/** This computer's own app reaches every terminal opened here; a peer only those it opened, for the same session. */
const owns = (t: Open, o: Owner) => (o.device === null && t.device === null) || (t.device === o.device && t.session === o.session);

/** Why a paste of several lines wasn't pasted, for the terminal panel to show (never dropped silently). */
export const PASTE_CANT_ASK = "Nothing was pasted: a paste of several lines needs your OK, and this environment can't ask for it yet. Paste one line at a time.";
export const PASTE_NOT_CONFIRMED = "Nothing was pasted: the paste of several lines wasn't confirmed.";
/** A paste whose card was taken down before its answer counted (the terminal closed, the link to the calling computer
 *  was lost, or the caller cancelled): nothing is pasted, a late yes included. */
export const PASTE_WITHDRAWN = "Nothing was pasted: the paste's card was withdrawn (its terminal closed, the other environment's link was lost, or the paste was cancelled).";

/** Said once in the engine's log when a Windows terminal runs its shell on pipes instead of a pseudo-console. */
export const PIPES_NOTE = "[terminal] a Windows terminal runs its shell on pipes, without a pseudo-console (no colours, cursor control or interactive programs)";

/** A shell on pipes: Windows without its pseudo-console helper. Enter is sent as a line end (`pipeEnter`), and there is
 *  no size to change. */
function pipeShell(cmd: string[], cwd: string, env: Record<string, string>, emit: (data: string) => void, done: (code: number | null) => void): ShellPort {
  const dec = new TextDecoder();
  const proc = Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const pump = async (s: ReadableStream<Uint8Array>) => { for await (const c of s) emit(dec.decode(c, { stream: true })); };
  void pump(proc.stdout);
  void pump(proc.stderr);
  void proc.exited.then((code) => done(code));
  return {
    write: (d) => { proc.stdin.write(pipeEnter(d)); void proc.stdin.flush(); },
    resize: () => {},
    close: () => proc.kill(),
  };
}

/** This computer's terminals. */
export class LocalTerminals {
  readonly #open = new Map<string, Open>();
  readonly #launch: ShellLauncher;
  readonly #confirmPaste: ((text: string, terminalId: string, signal?: AbortSignal) => Promise<boolean>) | undefined;
  readonly #conpty: string | null | undefined;
  readonly #log: (line: string) => void;
  #saidPipes = false;
  #seq = 0;

  /** `confirmPaste` shows the user a card for a paste of more than one line (`confirmPasteVia`, through the broker);
   *  without it, such a paste is refused with a reason that says so. On Windows, `conpty` is the pseudo-console helper
   *  (by default the one beside the engine's executable; null: none, the shell runs on pipes), and `log` takes the one
   *  line said when a terminal falls back to pipes (by default the engine's log, through stderr). */
  constructor(opts: { launch?: ShellLauncher; confirmPaste?: (text: string, terminalId: string, signal?: AbortSignal) => Promise<boolean>; conpty?: string | null; log?: (line: string) => void } = {}) {
    this.#launch = opts.launch ?? userShell;
    this.#confirmPaste = opts.confirmPaste;
    this.#conpty = opts.conpty;
    this.#log = opts.log ?? ((line) => console.error(line));
  }

  /** The pseudo-console helper to use, when there is one on disk. */
  #helper(): string | null {
    if (this.#conpty === null) return null;
    try {
      const path = this.#conpty ?? bundledConptyBinary();
      return existsSync(path) ? path : null;
    } catch {
      return null;
    }
  }

  /** Once per engine: the first terminal that runs on pipes says so in the log, with why. */
  #pipesNote(why: string): void {
    if (this.#saidPipes) return;
    this.#saidPipes = true;
    this.#log(`${PIPES_NOTE}: ${why}`);
  }

  /** Windows: the shell on a pseudo-console through the helper, or on pipes when there is none or it can't start one. */
  #windowsShell(cmd: string[], cwd: string, env: Record<string, string>, size: { cols: number; rows: number }, emit: (data: string) => void, done: (code: number | null) => void, onPipes: () => void): ShellPort {
    const helper = this.#helper();
    const program = cmd[0] === undefined ? null : isAbsoluteProgram(cmd[0]) ? cmd[0] : Bun.which(cmd[0], { PATH: env.PATH ?? env.Path ?? "" });
    if (helper === null || program === null || !isAbsoluteProgram(program)) {
      this.#pipesNote(helper === null ? "no moss-conpty beside the engine" : `the shell ${JSON.stringify(cmd[0] ?? "")} has no absolute path`);
      onPipes();
      return pipeShell(cmd, cwd, env, emit, done);
    }
    let port: ShellPort | undefined;
    const conpty = startConpty({
      binary: helper, cmd: [program, ...cmd.slice(1)], cwd, env, cols: size.cols, rows: size.rows, onData: emit, onExit: done,
      onFallback: (why, pending) => {
        this.#pipesNote(why);
        onPipes();
        port = pipeShell(cmd, cwd, env, emit, done);
        for (const d of pending) port.write(d);
      },
    });
    port ??= conpty;
    return { write: (d) => port!.write(d), resize: (c, r) => port!.resize(c, r), close: () => port!.close() };
  }

  get count(): number {
    return this.#open.size;
  }

  /** A shell in `cwd` (a real folder, resolved and fenced by the caller); its output goes to `output`. */
  open(cwd: string, size: { cols: number; rows: number }, owner: Owner, output: (o: TerminalOutput) => void): string {
    const { device, session } = owner;
    const id = `term_${++this.#seq}_${Date.now().toString(36)}`;
    const { cmd, env } = this.#launch(cwd);
    const dec = new TextDecoder();
    let entry!: Open;
    // A Windows shell on pipes (no console): every frame from then on says so, so a panel that subscribes late still hears it.
    let pipes = false;
    const mark = (): { pipes?: true } => (pipes ? { pipes: true } : {});
    const emit = (data: string) => {
      if (data.includes(BRACKET_ON)) entry.bracketed = true;
      if (data.includes(BRACKET_OFF)) entry.bracketed = false;
      output({ terminalId: id, data, ...mark() });
    };
    const done = (code: number | null) => {
      if (!this.#open.delete(id)) return;
      entry.ended?.abort();
      output({ terminalId: id, data: "", exited: { code }, ...mark() });
    };
    if (hostOs() !== "windows" && typeof Bun.Terminal === "function") {
      const proc = Bun.spawn(cmd, {
        cwd, env,
        terminal: { cols: size.cols, rows: size.rows, data: (_t, bytes) => emit(dec.decode(bytes, { stream: true })) },
      });
      void proc.exited.then((code) => { proc.terminal?.close(); done(code); });
      entry = {
        id, device, session, bracketed: false,
        write: (d) => { proc.terminal?.write(d); },
        resize: (c, r) => proc.terminal?.resize(c, r),
        close: () => { proc.kill(); proc.terminal?.close(); },
      };
    } else {
      // Windows: no PTY in Bun, so a pseudo-console through the helper beside the engine (pipes without it).
      entry = { id, device, session, bracketed: false, write: () => {}, resize: () => {}, close: () => {} };
      const shell = this.#windowsShell(cmd, cwd, env, size, emit, done, () => {
        pipes = true;
        // And a frame of its own at once, for a shell that prints nothing until it is typed into.
        setTimeout(() => { if (this.#open.has(id)) output({ terminalId: id, data: "", pipes: true }); }, 0);
      });
      entry.write = (d) => shell.write(d);
      entry.resize = (c, r) => shell.resize(c, r);
      entry.close = () => shell.close();
    }
    entry.ended = new AbortController();
    entry.pastes = new Map();
    entry.cancelled = [];
    this.#open.set(id, entry);
    return id;
  }

  /** `signal`: the caller's own cancel of a paste (a peer's `terminal.cancelPaste`, the app's). A paste of several lines
   *  raises a card; it is taken down when the terminal ends (closed, its shell exited, its device's link lost) or the
   *  caller cancels, and then nothing is pasted, whatever the answer says later. */
  async write(id: string, data: string, opts: { paste?: boolean; owner?: Owner; signal?: AbortSignal; pasteId?: string } = {}): Promise<void> {
    const t = this.#mine(id, opts.owner ?? HERE);
    if (data.length > TERMINAL_WRITE_MAX) throw new ContractError("invalid", `a write carries at most ${TERMINAL_WRITE_MAX} characters`);
    if (!opts.paste) {
      t.write(data);
      return;
    }
    if (/[\r\n]/.test(data.replace(/[\r\n]+$/, ""))) {
      if (!this.#confirmPaste) throw new ContractError("refused", PASTE_CANT_ASK);
      const mine = new AbortController();
      const key = opts.pasteId ?? Symbol("paste");
      if (opts.pasteId !== undefined && t.cancelled?.includes(opts.pasteId)) mine.abort();
      t.pastes?.set(key, mine);
      const signal = AbortSignal.any([mine.signal, ...(t.ended ? [t.ended.signal] : []), ...(opts.signal ? [opts.signal] : [])]);
      try {
        if (signal.aborted) throw new ContractError("refused", PASTE_WITHDRAWN);
        const yes = await this.#confirmPaste(data, id, signal);
        // A yes that came after the card was taken down counts for nothing.
        if (signal.aborted || !this.#open.has(id)) throw new ContractError("refused", PASTE_WITHDRAWN);
        if (!yes) throw new ContractError("refused", PASTE_NOT_CONFIRMED);
      } finally {
        if (t.pastes?.get(key) === mine) t.pastes.delete(key);
      }
    }
    t.write(t.bracketed ? `\u001b[200~${data}\u001b[201~` : data);
  }

  /** The caller takes down its own pending paste cards for a terminal (a peer's `terminal.cancelPaste`): the one with
   *  `pasteId` (remembered when its write hasn't arrived yet, so it is withdrawn on arrival), or with none, all of them. */
  cancelPastes(id: string, owner: Owner = HERE, pasteId?: string): void {
    const t = this.#open.get(id);
    if (!t || !owns(t, owner)) return;
    if (pasteId === undefined) {
      for (const p of [...(t.pastes?.values() ?? [])]) p.abort();
      return;
    }
    const p = t.pastes?.get(pasteId);
    if (p !== undefined) return p.abort();
    t.cancelled?.push(pasteId);
    if ((t.cancelled?.length ?? 0) > CANCELLED_PASTES_KEPT) t.cancelled?.shift();
  }

  resize(id: string, cols: number, rows: number, owner: Owner = HERE): void {
    this.#mine(id, owner).resize(cols, rows);
  }

  close(id: string, owner: Owner = HERE): void {
    const t = this.#open.get(id);
    if (!t || !owns(t, owner)) return;
    t.ended?.abort();
    t.close();
  }

  /** How many terminals `device` (null: this computer's app) has open here. */
  countFor(device: string | null): number {
    let n = 0;
    for (const t of this.#open.values()) if (t.device === device) n++;
    return n;
  }

  /** Closes a session's terminals here (its end; lanes A and D call `TerminalRouter.closeSession`). */
  closeSession(session: string, device?: string | null): number {
    let n = 0;
    for (const t of [...this.#open.values()]) {
      if (t.session !== session || (device !== undefined && t.device !== device)) continue;
      t.ended?.abort();
      t.close();
      n++;
    }
    return n;
  }

  /** Closes every terminal a device opened (its link went down). */
  closeDevice(device: string): void {
    for (const t of [...this.#open.values()]) if (t.device === device) { t.ended?.abort(); t.close(); }
  }

  closeAll(): void {
    for (const t of [...this.#open.values()]) { t.ended?.abort(); t.close(); }
  }

  #mine(id: string, owner: Owner): Open {
    const t = this.#open.get(id);
    if (!t || !owns(t, owner)) throw new ContractError("not_found", `no terminal ${id}`);
    return t;
  }
}

/** The holder's side over the link: `terminal.open`, `terminal.write`, `terminal.resize`, `terminal.close` from a peer,
 *  and `terminal_output` back to it. */
/** What another computer's terminal calls carry here (lane J's peer side of B's `terminal.*`): B's params, with the
 *  folder required, plus the session, the calling computer's level and the user's answer. */
/** The calling computer's fencing token, on every terminal call (`fencing.ts`). */
const Fence = { fence: FencingToken.optional() };
const PeerOpen = z.object({ cwd: TreePath, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000), session: SessionId.optional(), level: Level, answer: SignedCardAnswer.optional(), ...Fence });
/** A paste's id, which its cancel names. */
const PasteId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** How many cancelled paste ids one terminal remembers for writes still on their way. */
const CANCELLED_PASTES_KEPT = 16;
const PeerWrite = z.object({ terminalId: TerminalId, data: z.string().max(TERMINAL_WRITE_MAX), paste: z.boolean().optional(), pasteId: PasteId.optional(), session: SessionId.optional(), ...Fence });
const PeerResize = z.object({ terminalId: TerminalId, cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(1000), session: SessionId.optional(), ...Fence });
const PeerClose = z.object({ terminalId: TerminalId, session: SessionId.optional(), ...Fence });
/** A paste's cancel carries no fencing token (unlike every other terminal call): it can only take a card down, never act,
 *  and it is checked against the terminal's owner (device and session). */
const PeerCancelPaste = z.object({ terminalId: TerminalId, pasteId: PasteId.optional(), session: SessionId.optional() });

/** The most terminals one other computer keeps open here. */
export const TERMINALS_PER_DEVICE = 8;
/** What one terminal sends another computer at most, per second; the rest waits, and past `OUTPUT_BACKLOG_MAX` it is
 *  dropped with a note (#177's review). */
export const OUTPUT_BYTES_PER_SECOND = 2 * 1024 * 1024;
const OUTPUT_BACKLOG_MAX = 8 * 1024 * 1024;
const OUTPUT_TICK_MS = 50;
const OUTPUT_CHUNK_MAX = 1_000_000;

/** What another computer's `terminal_output` must look like to be taken. */
const PeerOutput = z.object({
  terminalId: TerminalId,
  data: z.string().max(OUTPUT_CHUNK_MAX),
  exited: z.object({ code: z.number().int().nullable() }).optional(),
  pipes: z.literal(true).optional(),
});

/** Paces one terminal's output to another computer at `rate` bytes a second, in order, with its exit last. Output
 *  goes out on a 50 ms tick and never at once, so small chunks are gathered rather than passed through one by one;
 *  past `backlog` waiting, output is dropped and a note says so, in a frame of its own. */
export function outputPacer(
  send: (o: TerminalOutput) => void,
  opts: { rate?: number; backlog?: number } = {},
): (o: TerminalOutput) => void {
  const rate = opts.rate ?? OUTPUT_BYTES_PER_SECOND;
  const backlog = opts.backlog ?? OUTPUT_BACKLOG_MAX;
  const queue: string[] = [];
  let queued = 0;
  let dropped = false;
  let exited: TerminalOutput["exited"];
  let pipes: false | "due" | "said" = false;
  let id = "";
  let timer: ReturnType<typeof setInterval> | null = null;
  const perTick = Math.max(1, Math.floor((rate * OUTPUT_TICK_MS) / 1000));
  const tick = () => {
    if (pipes === "due") {
      send({ terminalId: id, data: "", pipes: true });
      pipes = "said";
    }
    const mark = pipes ? { pipes: true as const } : {};
    let budget = perTick;
    let out = "";
    while (queue.length && budget > 0 && out.length < OUTPUT_CHUNK_MAX) {
      const head = queue[0]!;
      const take = Math.min(head.length, budget, OUTPUT_CHUNK_MAX - out.length);
      out += head.slice(0, take);
      budget -= take;
      if (take === head.length) queue.shift();
      else queue[0] = head.slice(take);
    }
    queued -= out.length;
    if (out) send({ terminalId: id, data: out, ...mark });
    if (queue.length === 0) {
      if (dropped) {
        send({ terminalId: id, data: "\r\n[moss: some output was dropped; the terminal printed faster than it could be sent]\r\n", ...mark });
        dropped = false;
      }
      if (exited !== undefined) send({ terminalId: id, data: "", exited, ...mark });
      if (timer) clearInterval(timer);
      timer = null;
    }
  };
  return (o) => {
    id = o.terminalId;
    if (o.exited) exited = o.exited;
    if (o.pipes && pipes === false) pipes = "due";
    if (o.data) {
      if (queued + o.data.length > backlog) dropped = true;
      else {
        queue.push(o.data);
        queued += o.data.length;
      }
    }
    // Never a tick at once: the first delivery waits for the next one (#177's check 2).
    if (!timer) {
      timer = setInterval(tick, OUTPUT_TICK_MS);
      (timer as { unref?: () => void }).unref?.();
    }
  };
}

function parse<T>(schema: z.ZodType<T>, raw: unknown, method: string): T {
  const r = schema.safeParse(raw);
  if (!r.success) throw new ContractError("invalid", `${method}: ${r.error.issues[0]?.message ?? "bad params"}`);
  return r.data;
}

export function serveTerminals(o: {
  transport: LinkTransport;
  holder: LocalHolder;
  terminals: LocalTerminals;
  level: () => Level;
  /** Whether `device` may call at all: a paired computer, not revoked. */
  mayCall: (device: string) => boolean;
  /** What checks the user's signed answer bound to `terminal.open` with its folder (the holder's own card). */
  answers?: Answers;
  clock: { now(): number };
  /** This computer's guard for the fencing token on every terminal call asked of it. */
  fence?: ActFence;
}): Unsubscribe {
  const t = o.transport;
  const offs: Unsubscribe[] = [];
  const guard = (from: string) => {
    if (!o.mayCall(from)) throw new ContractError("refused", "this environment isn't paired with yours");
  };
  offs.push(t.handle("terminal.open", async (raw, from) => {
    guard(from);
    const p = parse(PeerOpen, raw, "terminal.open");
    checkActFence(o.fence, p.fence, "terminal.open", from);
    // Stamped as tool.run is (review N2): a peer, for the session it names, fenced at the folder.
    const as: Caller = { kind: "peer", device: from, ...(p.session ? { sessionId: p.session } : {}) };
    // At most `TERMINALS_PER_DEVICE` open for one computer here (#177's review).
    if (o.terminals.countFor(from) >= TERMINALS_PER_DEVICE) throw new ContractError("refused", `your environment already has ${TERMINALS_PER_DEVICE} terminals open here`);
    const real = await o.holder.realFolder(p.cwd, { as });
    // An interactive shell has nothing for a reviewer to read: below `automatic` it takes the user's answer.
    await judgePeer({
      computer: o.holder.name, ownLevel: o.level(), callLevel: p.level, effect: "execute",
      method: "terminal.open", params: { cwd: p.cwd }, as, now: o.clock.now(),
      ...(p.answer ? { answer: p.answer } : {}), ...(o.answers ? { answers: o.answers } : {}),
    });
    const forward = outputPacer((out) => {
      void t.connect(from).then((l) => l.notify("terminal_output", out, { priority: "tokens" }), () => {});
    });
    const id = o.terminals.open(real, { cols: p.cols, rows: p.rows }, { device: from, session: p.session }, forward);
    return { terminalId: id };
  }));
  offs.push(t.handle("terminal.write", async (raw, from) => {
    guard(from);
    const p = parse(PeerWrite, raw, "terminal.write");
    checkActFence(o.fence, p.fence, "terminal.write", from);
    await o.terminals.write(p.terminalId, p.data, { paste: p.paste === true, owner: { device: from, session: p.session }, ...(p.pasteId !== undefined ? { pasteId: p.pasteId } : {}) });
    return { ok: true };
  }));
  // The calling computer cancelled its paste (its own call was cancelled): its card here comes down.
  offs.push(t.onNotify("terminal.cancelPaste", (raw, from) => {
    if (!o.mayCall(from)) return;
    const p = PeerCancelPaste.safeParse(raw);
    if (!p.success) return;
    o.terminals.cancelPastes(p.data.terminalId, { device: from, session: p.data.session }, p.data.pasteId);
  }));
  offs.push(t.handle("terminal.resize", (raw, from) => {
    guard(from);
    const p = parse(PeerResize, raw, "terminal.resize");
    checkActFence(o.fence, p.fence, "terminal.resize", from);
    o.terminals.resize(p.terminalId, p.cols, p.rows, { device: from, session: p.session });
    return { ok: true };
  }));
  offs.push(t.handle("terminal.close", (raw, from) => {
    guard(from);
    const p = parse(PeerClose, raw, "terminal.close");
    checkActFence(o.fence, p.fence, "terminal.close", from);
    o.terminals.close(p.terminalId, { device: from, session: p.session });
    return { ok: true };
  }));
  offs.push(t.handle("terminal.closeSession", (raw, from) => {
    guard(from);
    const p = parse(z.object({ session: SessionId, ...Fence }), raw, "terminal.closeSession");
    checkActFence(o.fence, p.fence, "terminal.closeSession", from);
    return { closed: o.terminals.closeSession(p.session, from) };
  }));
  offs.push(t.watch((view) => { if (!view.up) o.terminals.closeDevice(view.peer); }));
  return () => { for (const off of offs) off(); };
}

export interface TerminalRouterOptions {
  transport: LinkTransport;
  self: () => string;
  local: { holder: LocalHolder; terminals: LocalTerminals; level: () => Level };
  /** A computer by name: its device, whether it is online, and the calling computer's level for it. */
  computer: (name: string) => { computer: string; device: string; online: boolean; level: Level } | undefined;
  /** Shows the user the holder's card for opening a terminal there (R1). */
  ask?: AnswerAsker;
  /** This computer's fencing token, on every terminal call it asks of another. */
  fence?: ActFence;
}

/** The terminals the app and the panel open (B's `terminal.*`, behind the router's `terminal` capability), on any
 *  computer, in a folder of the tree: this computer's here, another's over the link. */
export class TerminalRouter {
  readonly #o: TerminalRouterOptions;
  /** Remote terminals, by id: which device holds each, and its session. */
  readonly #remote = new Map<string, { device: string; computer: string; session?: string }>();
  readonly #listeners = new Set<(o: TerminalOutput) => void>();
  readonly #off: Unsubscribe;

  constructor(o: TerminalRouterOptions) {
    this.#o = o;
    this.#off = o.transport.onNotify("terminal_output", (params, from) => {
      const parsed = PeerOutput.safeParse(params);
      if (!parsed.success) return;
      const out = parsed.data as TerminalOutput;
      const r = this.#remote.get(out.terminalId);
      if (!r || r.device !== from) return;
      if (out.exited) this.#remote.delete(out.terminalId);
      this.#emit(out);
    });
  }

  /** Every terminal's output, as `terminal_output` events for the app. */
  onOutput(fn: (o: TerminalOutput) => void): Unsubscribe {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** B's `terminal.open`: the user's shell on `computer`, in `cwd` (a tree folder there; its home when left out). `as`
   *  is who asked: the user's app, or a layer with the `terminal` capability, which a computer at read-only refuses. */
  async open(p: { computer: string; cwd?: string; cols: number; rows: number; session?: string; answer?: SignedCardAnswer; origin?: TurnOrigin }, as: Caller = { kind: "user", client: "app" }): Promise<{ terminalId: string }> {
    const where = this.#o.computer(p.computer);
    if (!where) throw new ContractError("not_found", `no environment ${p.computer}`);
    if (!where.online) throw new ContractError("computer_offline", `${where.computer} is offline`, { computer: where.computer });
    const cwd = p.cwd ?? `home/${where.computer}`;
    // A terminal is the person's own shell, outside every sandbox (lane XC's C, the review's last items): a session
    // (a bot's or an agent's conversation) opens none, on any computer. No product door opens one as a session.
    if (as.kind === "session") throw new ContractError("refused", "a terminal is the person's own shell; a session opens none");
    if (where.computer === this.#o.self()) {
      if (as.kind !== "user" && as.kind !== "core" && this.#o.local.level() === "read-only") {
        throw new ContractError("refused", `${where.computer} is read-only; it opens no terminal for a plugin`);
      }
      const real = await this.#o.local.holder.realFolder(cwd, { as });
      const terminalId = this.#o.local.terminals.open(real, p, { device: null, session: p.session }, (o) => this.#emit(o));
      return { terminalId };
    }
    try {
      const link = await this.#o.transport.connect(where.device);
      const r = await withAnswer(p.answer ? undefined : this.#o.ask, { as, ...(p.origin === undefined ? {} : { origin: p.origin }) }, (answer) => link.request<{ terminalId: string }>("terminal.open", {
        cwd, cols: p.cols, rows: p.rows, level: where.level, ...fenceParam(this.#o.fence),
        ...(p.session ? { session: p.session } : {}), ...((answer ?? p.answer) ? { answer: answer ?? p.answer } : {}),
      }));
      this.#remote.set(r.terminalId, { device: where.device, computer: where.computer, ...(p.session ? { session: p.session } : {}) });
      return r;
    } catch (e) {
      throw offlineAs(where.computer, e);
    }
  }

  /** A folder of the tree on this environment as the disk names it, for a terminal opened there; refused for one that is elsewhere. */
  async folderHere(cwd: string, as: Caller): Promise<string> {
    return this.#o.local.holder.realFolder(cwd, { as });
  }

  /** `as`: who writes; a session never does (a terminal takes the person's key presses and pastes alone). */
  /** `signal`: the caller cancels (a paste's card, here or on the computer that holds the terminal, comes down). */
  async write(terminalId: string, data: string, opts: { paste?: boolean; as: Caller; signal?: AbortSignal }): Promise<void> {
    if (opts.as.kind === "session") throw new ContractError("refused", "a session writes into no terminal; it takes the person's own key presses and pastes");
    const r = this.#remote.get(terminalId);
    if (!r) return this.#o.local.terminals.write(terminalId, data, { ...(opts.paste === true ? { paste: true } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
    // A cancellable paste has its own id, which the cancel names: a cancel that overtakes its write still takes it down.
    const pasteId = opts.paste && opts.signal !== undefined ? crypto.randomUUID() : undefined;
    const cancel = () => {
      void this.#o.transport.connect(r.device).then((l) => l.notify("terminal.cancelPaste", { terminalId, pasteId, ...(r.session ? { session: r.session } : {}) }), () => {});
    };
    if (pasteId !== undefined) {
      if (opts.signal!.aborted) throw new ContractError("refused", PASTE_WITHDRAWN);
      opts.signal!.addEventListener("abort", cancel, { once: true });
    }
    try {
      await this.#request(r, "terminal.write", { terminalId, data, ...(opts.paste ? { paste: true } : {}), ...(pasteId !== undefined ? { pasteId } : {}), ...(r.session ? { session: r.session } : {}) });
    } finally {
      opts.signal?.removeEventListener("abort", cancel);
    }
  }

  async resize(terminalId: string, cols: number, rows: number): Promise<void> {
    const r = this.#remote.get(terminalId);
    if (!r) return this.#o.local.terminals.resize(terminalId, cols, rows);
    await this.#request(r, "terminal.resize", { terminalId, cols, rows, ...(r.session ? { session: r.session } : {}) });
  }

  async close(terminalId: string): Promise<void> {
    const r = this.#remote.get(terminalId);
    if (!r) return this.#o.local.terminals.close(terminalId);
    this.#remote.delete(terminalId);
    await this.#request(r, "terminal.close", { terminalId, ...(r.session ? { session: r.session } : {}) }).catch(() => {});
  }

  /** A session ended (lanes A and D): its terminals close here and on every computer that holds one. */
  async closeSession(session: string): Promise<number> {
    let n = this.#o.local.terminals.closeSession(session, null);
    const devices = new Map<string, { device: string; computer: string }>();
    for (const [id, r] of [...this.#remote]) {
      if (r.session !== session) continue;
      this.#remote.delete(id);
      devices.set(r.device, r);
    }
    for (const r of devices.values()) {
      try {
        const link = await this.#o.transport.connect(r.device);
        n += (await link.request<{ closed: number }>("terminal.closeSession", { session, ...fenceParam(this.#o.fence) })).closed;
      } catch {
        // offline: that computer closed them when the link dropped
      }
    }
    return n;
  }

  /** Closes every terminal it opened elsewhere, then stops listening. */
  dispose(): void {
    for (const [id, r] of [...this.#remote]) void this.#request(r, "terminal.close", { terminalId: id, ...(r.session ? { session: r.session } : {}) }).catch(() => {});
    this.#remote.clear();
    this.#off();
    this.#listeners.clear();
  }

  async #request(r: { device: string; computer: string }, method: string, params: unknown): Promise<void> {
    try {
      const link = await this.#o.transport.connect(r.device);
      await link.request(method, { ...(params as object), ...fenceParam(this.#o.fence) });
    } catch (e) {
      throw offlineAs(r.computer, e);
    }
  }

  #emit(o: TerminalOutput): void {
    for (const fn of [...this.#listeners]) {
      try {
        fn(o);
      } catch {
        // a listener's failure is its own
      }
    }
  }
}
