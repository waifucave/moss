// `moss ping <bot or session> "text"`: tells a bot or a session something from a script, a cron entry, a git hook or a build, on any of the
// person's computers. The engine here finds it wherever it lives (`session.ping`, core sessions/ping.ts) and answers once it is on its way.
//
// * `--after -- <command>` runs the command first, its output shown as ever, and pings with its exit code and the end of what it printed. This
//   command then ends with that exit code, so a hook or a build that wraps a step in it still fails where the step did.
// * A ping has one id, however often it is asked: an answer that got lost is asked for again, and the ping arrives once.
// * What the bot or session reads is English, as all a model reads; what the person reads is in their language.
import { randomBytes } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import type { PingResult, PingTarget } from "@waifucave/moss-protocol";
import { engineWords } from "./engine-words";
import { failureText, NOT_RUNNING, TOKEN_UNREADABLE } from "./command-failure";
import { t, usage, type WordKey } from "./words";

export const PING_USAGE = [
  usage('moss ping <bot|session> "<text>" [--now] [--json]'),
  '       moss ping <bot|session> ["<text>"] [--now] [--json] --after -- <command>',
  `       moss ping   ${t("cli.ping.upHelp")}`,
].join("\n");

/** The last of a command's output that goes with its ping: so many characters. */
const TAIL_MAX = 4_000;
/** The longest text a ping takes (`session.ping`). */
const TEXT_MAX = 90_000;
/** How long a ping after a command is tried for an engine that doesn't answer (it may be starting again after an update), and a plain one. */
const AFTER_TRIES = 20, PLAIN_TRIES = 3, TRY_AGAIN_MS = 3_000;

export interface PingArgs { to: string; text: string; now: boolean; json: boolean; command?: string[] }

export function parsePingArgs(argv: readonly string[]): PingArgs | undefined {
  const cut = argv.indexOf("--"), own = cut < 0 ? argv : argv.slice(0, cut), command = cut < 0 ? [] : argv.slice(cut + 1);
  const flags = new Set(own.filter((a) => a.startsWith("--"))), words = own.filter((a) => !a.startsWith("--"));
  const after = flags.has("--after");
  if ([...flags].some((f) => !["--now", "--json", "--after"].includes(f)) || after !== (cut >= 0) || (after && command.length === 0)) return undefined;
  const [to, ...said] = words, text = said.join(" ").trim();
  if (to === undefined || to.trim() === "" || (text === "" && !after)) return undefined;
  return { to, text, now: flags.has("--now"), json: flags.has("--json"), ...(after ? { command } : {}) };
}

/** How a command ended. `code`: as a shell says it, 128 and the signal's number for one a signal ended, 127 for one that couldn't be started. */
export interface Ran { code: number; tail: string; tookMs: number; notStarted?: string }

/** Runs the command as it was given, its output passed on as it comes: one word with spaces in it is a shell's line. `toErr`: all of it goes to stderr
 *  (a run whose own stdout is read by a program). */
export async function runCommand(command: readonly string[], o: { toErr?: boolean } = {}): Promise<Ran> {
  const began = performance.now(), one = command.length === 1 && /\s/.test(command[0]!) ? command[0]! : undefined;
  const line = one === undefined ? [...command] : process.platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", one] : ["/bin/sh", "-c", one];
  let tail = "";
  // Ctrl+C is the command's: it ends by it, and the ping still says so.
  const stay = () => {};
  process.on("SIGINT", stay);
  try {
    const proc = Bun.spawn(line, { stdin: "inherit", stdout: "pipe", stderr: "pipe" });
    const pass = async (from: ReadableStream<Uint8Array>, to: NodeJS.WriteStream) => {
      const text = new TextDecoder();
      for await (const chunk of from) {
        to.write(chunk);
        tail = `${tail}${text.decode(chunk, { stream: true })}`.slice(-4 * TAIL_MAX);
      }
    };
    const passed = Promise.all([pass(proc.stdout, o.toErr === true ? process.stderr : process.stdout), pass(proc.stderr, process.stderr)]);
    const code = await proc.exited;
    // (Something it left running may hold its output open: that isn't waited for.)
    await Promise.race([passed, Bun.sleep(1_000)]);
    return { code, tail, tookMs: performance.now() - began };
  } catch (err) {
    return { code: 127, tail, tookMs: performance.now() - began, notStarted: err instanceof Error ? err.message : String(err) };
  } finally {
    process.off("SIGINT", stay);
  }
}

const took = (ms: number): string => {
  const s = Math.round(ms / 1_000);
  return s < 60 ? `${s} s` : s < 3_600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3_600)} h ${Math.floor((s % 3_600) / 60)} min`;
};

/** What a ping after a command says. */
export function afterText(text: string, command: readonly string[], r: Ran): string {
  const line = command.join(" ").slice(0, 500), tail = stripVTControlCharacters(r.tail).replace(/\r\n/g, "\n").trimEnd(), end = tail.slice(-TAIL_MAX);
  return [
    ...(text === "" ? [] : [text, ""]),
    r.notStarted === undefined ? `The command \`${line}\` ended with exit code ${r.code} after ${took(r.tookMs)}.` : `The command \`${line}\` couldn't be started: ${r.notStarted}`,
    ...(end === "" ? [] : [end.length < tail.length ? "The end of its output:" : "Its output:", end]),
  ].join("\n");
}

const plain = (s: string): string => stripVTControlCharacters(s).replace(/\p{Cc}|\p{Bidi_Control}/gu, " ").trim();
const named = (x: PingTarget): string => t("cli.ping.target", { name: plain(x.name), id: x.id, computer: x.computer });
const SAID: Record<Exclude<PingResult["state"], "several">, WordKey> = { started: "cli.ping.started", joined: "cli.ping.joined", queued: "cli.ping.queued", waiting: "cli.ping.waiting" };

export interface PingDeps {
  call(method: string, params: unknown): Promise<unknown>;
  out(line: string): void;
  err(line: string): void;
  run?: typeof runCommand;
  sleep?(ms: number): Promise<void>;
}

/** The exit code: 0 once the ping is on its way, else 1; after a command, the command's own where it failed. */
export async function runPing(argv: readonly string[], d: PingDeps): Promise<number> {
  const a = parsePingArgs(argv);
  if (a === undefined) {
    d.err(PING_USAGE);
    return 2;
  }
  const ran = a.command === undefined ? undefined : await (d.run ?? runCommand)(a.command, { toErr: a.json });
  const text = (ran === undefined ? a.text : afterText(a.text, a.command!, ran)).slice(0, TEXT_MAX);
  const exit = ran === undefined ? {} : { exitCode: ran.code };
  const fail = (error: string, targets?: readonly PingTarget[]): number => {
    if (a.json) d.out(JSON.stringify({ ok: false, error, ...(targets === undefined ? {} : { targets }), ...exit }));
    else {
      d.err(engineWords(error));
      for (const x of targets ?? []) d.err(`  ${named(x)}`);
    }
    return ran !== undefined && ran.code !== 0 ? ran.code : 1;
  };
  const id = `p${randomBytes(12).toString("hex")}`;
  let r: PingResult;
  for (let tries = 1; ; tries++) {
    try {
      r = await d.call("session.ping", { to: a.to, text, id, ...(a.now ? { now: true } : {}) }) as PingResult;
      break;
    } catch (err) {
      // The engine's own refusal carries a number; without one it didn't answer. One that isn't there is waited for only after a command.
      const answered = typeof (err as { code?: unknown } | null)?.code === "number", said = failureText(err);
      if (answered || said === TOKEN_UNREADABLE || (said === NOT_RUNNING && ran === undefined) || tries >= (ran === undefined ? PLAIN_TRIES : AFTER_TRIES)) return fail(said);
      await (d.sleep ?? Bun.sleep)(TRY_AGAIN_MS);
    }
  }
  if (r.state === "several") return fail(t("cli.ping.several", { name: plain(a.to) }), r.targets);
  if (a.json) d.out(JSON.stringify({ ok: true, state: r.state, to: r.targets[0], ...exit }));
  else (ran === undefined ? d.out : d.err)(t(SAID[r.state], { to: named(r.targets[0]!), computer: r.targets[0]!.computer }));
  return ran?.code ?? 0;
}
