// The terminal tabs an agent opens beside its session (`Terminal`): one command each, seen, typed into, stopped and closed by the person,
// and going on after the agent's turn. The agent reads a tab and may stop or close the ones it opened; it types into none.
//
// Nothing here judges: `agents/manager.ts` asks the session's approval check first, for the exact line. What runs is that line alone:
//   * inside (the usual): under the sandbox every command of the session gets. That sandbox gives no terminal device, so the
//     program runs on pipes, and what the person types is echoed and sent line by line here (`PipeKeys`);
//   * outside: in the person's own shell, on a terminal, once the level, the reviewer or the person said yes.
// A tab ends with its command and stays, with what it said, until it is closed; the same tab may then take the agent's next one.
//
// Beside them stand the tabs of commands the person ran from a reply (`line`): in the person's own shell, on a terminal, at their press alone
// (`app-terminals.ts`). The agent reads those as it does the person's other terminals, and stops, closes or uses none.
import { ContractError } from "../contracts/common";
import type { LocalStarter } from "../exec-tools/local";
import { hostOs } from "../tree/names";
import { LocalTerminals, userShell, type TerminalOutput } from "../tree/terminals";
import type { TerminalTabs } from "./terminal-tabs";

/** The most tabs of an agent beside one session, and the most of commands the person ran from its replies; an ended one makes room. */
export const AGENT_TABS_MAX = 8;
export const TAB_TITLE_MAX = 60;
const SIZE = { cols: 100, rows: 30 };

/** What the window draws of them (`SessionView.terminals`). */
export interface AgentTab {
  id: string; title: string; running: boolean;
  /** A command the person ran from a reply: which reply, and where its block begins there. */
  line?: ReplyLine;
  /** Of such a one that has ended: how; null when it was stopped. */
  code?: number | null;
}
export interface ReplyLine { seq: number; at: number }

/** What the person types to a program on pipes, as a terminal's line would take it: echoed, corrected, sent at Enter. */
export class PipeKeys {
  #line = "";
  constructor(private readonly o: { echo(text: string): void; send(text: string): void; end(): void; interrupt(): void }) {}

  type(data: string): void {
    // Arrow keys and other escapes have no meaning on a line of pipes.
    for (const c of data.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|O.|.)?/g, "").replace(/\r\n/g, "\r")) {
      if (c === "\r" || c === "\n") { this.o.echo("\r\n"); this.o.send(`${this.#line}\n`); this.#line = ""; }
      else if (c === "\u007f" || c === "\b") { if (this.#line !== "") { this.#line = [...this.#line].slice(0, -1).join(""); this.o.echo("\b \b"); } }
      else if (c === "\u0003") { this.o.echo("^C\r\n"); this.#line = ""; this.o.interrupt(); }
      else if (c === "\u0004") { if (this.#line === "") this.o.end(); }
      else if (c === "\u0015") { this.o.echo("\b \b".repeat([...this.#line].length)); this.#line = ""; }
      else if (c >= " " || c === "\t") { this.#line += c; this.o.echo(c); }
    }
  }
}

interface Run { type(data: string, paste: boolean): Promise<void> | void; stop(): void }
interface Tab extends AgentTab { session: string; run?: Run; n: number }

export interface AgentTerminalsOptions {
  book: TerminalTabs;
  /** How a command of a session is started here under its own sandbox. */
  inside: LocalStarter;
  /** The person's yes to a paste of several lines (the node's terminals' own). */
  confirmPaste?: (text: string, terminalId: string, signal?: AbortSignal) => Promise<boolean>;
  /** A session's tabs changed: for its view. */
  changed(session: string, tabs: AgentTab[]): void;
  /** Test seam: the program and arguments of the person's shell for a line. */
  shell?: (cwd: string, command: string) => { cmd: string[]; env: Record<string, string> };
}

/** The person's own login shell, running this one line. bash says "logout" when a line ends the shell itself (`exit`), which is no word of the command's: there
 *  the line runs in a subshell, with all the shell has set up. */
export const loginLine = (shell: string, command: string): string[] => [shell, "-l", "-i", "-c", ...(/(^|\/)(ba)?sh$/.test(shell) ? ['(eval "$1")', "bash", command] : [command])];

function shellLine(cwd: string, command: string): { cmd: string[]; env: Record<string, string> } {
  const own = userShell(cwd);
  if (hostOs() !== "windows") return { env: own.env, cmd: loginLine(own.cmd[0]!, command) };
  return { env: own.env, cmd: [...own.cmd, ...(/cmd\.exe$/i.test(own.cmd[0]!) ? ["/d", "/c"] : ["-Command"]), command] };
}

export class AgentTerminals {
  readonly #o: AgentTerminalsOptions;
  readonly #tabs = new Map<string, Tab>();
  readonly #listeners = new Set<(o: TerminalOutput) => void>();
  readonly #outside: LocalTerminals;
  #launch: { cmd: string[]; env: Record<string, string> } | undefined;
  #seq = 0;

  constructor(o: AgentTerminalsOptions) {
    this.#o = o;
    this.#outside = new LocalTerminals({ launch: () => this.#launch!, ...(o.confirmPaste === undefined ? {} : { confirmPaste: o.confirmPaste }) });
  }

  onOutput(fn: (o: TerminalOutput) => void): () => void { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  has(id: string): boolean { return this.#tabs.has(id); }
  of(session: string): AgentTab[] { return [...this.#tabs.values()].filter((t) => t.session === session).map(({ id, title, running, line, code }) => ({ id, title, running, ...(line === undefined ? {} : { line, ...(running ? {} : { code: code ?? null }) }) })); }

  /** Runs the line of a reply for the person: in a tab of its own, or the one it ran in before once it has ended there. */
  async run(o: { session: string; command: string; cwd: string; folder?: string; line: ReplyLine }): Promise<string> {
    const had = [...this.#tabs.values()].find((t) => t.session === o.session && t.line?.seq === o.line.seq && t.line.at === o.line.at);
    // (Pressed twice, before the first answer came: it runs once.)
    if (had?.running === true) return had.id;
    return this.open({ ...o, title: o.command, outside: true, ...(had === undefined ? {} : { tab: had.id }) });
  }

  /** Runs `command` in a tab: a new one, or `tab` when its command has ended. `cwd`: a folder of this disk, `folder` its name in the tree. */
  async open(o: { session: string; title: string; command: string; cwd: string; folder?: string; outside: boolean; tab?: string; line?: ReplyLine }): Promise<string> {
    const title = o.title.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, TAB_TITLE_MAX) || "Terminal";
    let t: Tab;
    if (o.tab !== undefined) {
      const have = this.#tabs.get(o.tab);
      if (have === undefined || have.session !== o.session || (have.line === undefined) !== (o.line === undefined)) throw new ContractError("not_found", "that tab isn't one you opened; leave tab out for a new one");
      if (have.running) throw new ContractError("conflict", "a command still runs in that tab; leave tab out for a new one, or stop it first");
      t = have;
    } else {
      const mine = [...this.#tabs.values()].filter((x) => x.session === o.session && (x.line === undefined) === (o.line === undefined));
      if (mine.length >= AGENT_TABS_MAX) {
        const ended = mine.find((x) => !x.running);
        if (ended === undefined) throw new ContractError("refused", `${o.line === undefined ? "you have " : ""}${AGENT_TABS_MAX} commands ${o.line === undefined ? "" : "from replies are "}running in tabs here; stop or close one first`);
        this.#drop(ended);
      }
      const id = `tab_${++this.#seq}_${Date.now().toString(36)}`;
      t = { id, session: o.session, title, running: false, n: 0, ...(o.line === undefined ? {} : { line: o.line }) };
      this.#tabs.set(id, t);
      this.#o.book.opened(id, o.session, o.folder, title, o.line !== undefined);
    }
    t.title = title;
    t.running = true;
    const n = ++t.n;
    this.#o.book.again(t.id, title);
    // Pressed again, what the person sees is what it says this time.
    if (o.line !== undefined && n > 1) this.#say(t, n, "\u001b[H\u001b[2J");
    // The line it runs stands first, as it does under a prompt.
    this.#say(t, n, `$ ${o.command.replace(/\r?\n/g, "\r\n")}\r\n`);
    try {
      t.run = o.outside ? this.#startOutside(t, n, o) : await this.#startInside(t, n, o);
    } catch (err) {
      this.#ended(t, n, null, `${err instanceof Error ? err.message : String(err)}\r\n`);
      throw err;
    }
    // It may have been closed while it started.
    if (!this.#tabs.has(t.id)) t.run.stop();
    this.#changed(t.session);
    return t.id;
  }

  async #startInside(t: Tab, n: number, o: { session: string; command: string; cwd: string }): Promise<Run> {
    const gone = new AbortController();
    const dec = new TextDecoder();
    const handle = await this.#o.inside({ session: o.session, command: o.command, cwd: o.cwd, ...(hostOs() === "windows" ? { shell: "powershell" as const } : {}) })({
      signal: gone.signal, onOutput: (c) => this.#say(t, n, typeof c === "string" ? c : dec.decode(c, { stream: true })),
    });
    const stop = () => { gone.abort(); handle.stop(); };
    if (handle.readOnlyFolder !== undefined) this.#say(t, n, `${handle.readOnlyFolder}\r\n`);
    // Why it could not run stands on the tab. What its sandbox says of a command that ran (a folder it couldn't write or see, a file moved aside) goes to
    // the agent with what it reads: no word of the program's, and nothing the person can do about it here.
    void handle.done.then((end) => {
      const ran = end.why === "exited" || end.why === "stopped";
      if (ran && end.note !== undefined && t.n === n) this.#o.book.noted(t.id, end.note);
      this.#ended(t, n, end.code, ran || end.note === undefined ? undefined : `${end.note.replace(/\r?\n/g, "\r\n")}\r\n`);
    });
    const send = (text: string, eof: boolean) => void handle.input(text, eof).catch(() => { /* it has ended, or takes no input */ });
    const keys = new PipeKeys({ echo: (x) => this.#say(t, n, x), send: (x) => send(x, false), end: () => send("", true), interrupt: stop });
    return {
      stop,
      type: async (data, paste) => {
        if (paste && /[\r\n]/.test(data.replace(/[\r\n]+$/, "")) && (await this.#o.confirmPaste?.(data, t.id, gone.signal)) !== true) throw new ContractError("refused", "Nothing was pasted: the paste of several lines wasn't confirmed.");
        keys.type(data);
      },
    };
  }

  #startOutside(t: Tab, n: number, o: { session: string; command: string; cwd: string }): Run {
    this.#launch = (this.#o.shell ?? shellLine)(o.cwd, o.command);
    let pipes = false;
    const id = this.#outside.open(o.cwd, SIZE, { device: null, session: o.session }, (out) => {
      if (out.pipes) pipes = true;
      if (out.data !== "" || out.pipes) this.#say(t, n, out.data, out.pipes);
      if (out.exited !== undefined) this.#ended(t, n, out.exited.code);
    });
    const stop = () => this.#outside.close(id);
    // Without a console (Windows without its helper) nothing echoes a key or keeps a line until Enter: it is done here, as for a command under a sandbox.
    const send = (text: string) => void this.#outside.write(id, text).catch(() => { /* it has ended */ });
    const keys = new PipeKeys({ echo: (x) => this.#say(t, n, x), send, end: () => send("\u0004"), interrupt: stop });
    return {
      stop,
      type: async (data, paste) => {
        if (pipes && !(paste && /[\r\n]/.test(data.replace(/[\r\n]+$/, "")))) keys.type(data);
        else await this.#outside.write(id, data, paste ? { paste: true } : {});
      },
    };
  }

  /** The person's key presses or paste. */
  async write(id: string, data: string, paste = false): Promise<void> {
    const t = this.#tabs.get(id);
    if (t?.run === undefined || !t.running) return;
    await t.run.type(data, paste);
  }

  /** Ends the command; the tab stays with what it said. */
  stop(id: string): void { this.#tabs.get(id)?.run?.stop(); }

  close(id: string): void {
    const t = this.#tabs.get(id);
    if (t === undefined) return;
    this.#drop(t);
    this.#changed(t.session);
  }

  closeSession(session: string): void { for (const t of [...this.#tabs.values()]) if (t.session === session) this.#drop(t); }
  closeAll(): void { for (const t of [...this.#tabs.values()]) this.#drop(t); }

  #drop(t: Tab): void {
    this.#tabs.delete(t.id);
    this.#o.book.closed(t.id);
    if (t.running) t.run?.stop();
  }

  #changed(session: string): void { this.#o.changed(session, this.of(session)); }

  /** Output of the tab's `n`th command; what an earlier one still says is let go. */
  #say(t: Tab, n: number, data: string, pipes?: boolean): void {
    if (t.n !== n || !this.#tabs.has(t.id)) return;
    this.#emit({ terminalId: t.id, data, ...(pipes ? { pipes: true } : {}) });
  }

  #ended(t: Tab, n: number, code: number | null, note?: string): void {
    if (t.n !== n || !t.running) return;
    t.running = false;
    t.code = code;
    delete t.run;
    if (!this.#tabs.has(t.id)) return;
    this.#emit({ terminalId: t.id, data: note ?? "", exited: { code } });
    this.#changed(t.session);
  }

  #emit(o: TerminalOutput): void {
    this.#o.book.output(o);
    for (const fn of [...this.#listeners]) fn(o);
  }
}
