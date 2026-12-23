// This Mac's voice, a provider of MOSS Voice's (`moss.voice.providers`, spec §6.6): macOS's own recogniser and its own voice, through one small program of this
// plugin's (`mac/main.swift`, built into `bin/moss-voice` by the release). It needs no key and no account, it works without the internet, and nothing said or
// spoken leaves the Mac. It opens no microphone and no loudspeaker: the sound comes from MOSS Voice and goes back to it.
//
// macOS keeps the model of each language it writes down itself. One that isn't on the Mac yet comes from Apple at the first dictation, once.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HandlerContext } from "@waifucave/moss-plugin-sdk";

export const PROGRAM = join(import.meta.dir, "..", "bin", "moss-voice");
type Answer = { text?: string; ready?: boolean; why?: string; language?: string; error?: string; detail?: string };
type Run = (args: readonly string[], input: Uint8Array | string, signal?: AbortSignal) => { out: ReadableStream<Uint8Array>; exited: Promise<number> };

const program: Run = (args, input, signal) => {
  const p = Bun.spawn([PROGRAM, ...args], { stdin: typeof input === "string" ? new TextEncoder().encode(input) : input, stdout: "pipe", stderr: "ignore", env: { HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8" }, ...(signal !== undefined ? { signal } : {}) });
  return { out: p.stdout, exited: p.exited };
};
let run: Run = program;
let there = (): boolean => existsSync(PROGRAM);
/** Test seam: what stands for the program (undefined: the program). */
export function setProgram(r: Run | undefined): void {
  run = r ?? program;
  there = r === undefined ? () => existsSync(PROGRAM) : () => true;
  fetching = undefined;
}

async function ask(args: readonly string[], input: Uint8Array | string = "", signal?: AbortSignal): Promise<Answer> {
  const { out } = run(args, input, signal);
  const said = await new Response(out).text();
  try {
    return JSON.parse(said) as Answer;
  } catch {
    return { error: "failed" };
  }
}
const inLanguage = (l: unknown): string[] => (typeof l === "string" && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(l) ? ["--language", l] : []);

/** Whether macOS can write down the person's language. A model that isn't here yet counts as ready: it comes at the first dictation. */
export async function ready(args?: { language?: unknown }): Promise<{ ready: boolean; why?: string }> {
  if (!there()) return { ready: false, why: "its program isn't in this copy of MOSS" };
  const a = await ask(["ready", ...inLanguage(args?.language)]);
  if (a.ready === true || a.why === "model" || a.why === "downloading") return { ready: true };
  return { ready: false, why: a.why === "language" ? "macOS doesn't write down this Mac's language; choose another under The language you speak" : "macOS doesn't offer it on this Mac" };
}

/** One fetch at a time, whoever waits for it. */
let fetching: Promise<Answer> | undefined;
export async function listen(args: { audio?: Uint8Array; format: string; language?: unknown }, ctx: Pick<HandlerContext, "signal">): Promise<{ text: string }> {
  if (!(args.audio instanceof Uint8Array) || args.format !== "pcm16-16k") throw new Error("this Mac writes down a 16 kHz recording");
  const language = inLanguage(args.language);
  let a = await ask(["listen", ...language], args.audio, ctx.signal);
  if (a.error === "model") {
    fetching ??= ask(["install", ...language]).finally(() => { fetching = undefined; });
    if ((await fetching).ready !== true) throw new Error("macOS fetches its language model from Apple the first time, and that didn't work: is this Mac online?");
    a = await ask(["listen", ...language], args.audio, ctx.signal);
  }
  if (typeof a.text !== "string") throw new Error(a.error === "language" ? "macOS doesn't write down this language" : "macOS couldn't write it down");
  return { text: a.text };
}

/** `voice`: one of the Mac's by its identifier; anything else is the Mac's own choice for the language. */
export async function speak(args: { text: string; voice?: string; language?: unknown; format?: string }, ctx: Pick<HandlerContext, "signal">): Promise<ReadableStream<Uint8Array>> {
  if (args.format !== undefined && args.format !== "pcm16-24k") throw new Error(`"${args.format}" isn't a format this Mac speaks in`);
  if (!there()) throw new Error("its program isn't in this copy of MOSS");
  const voice = typeof args.voice === "string" && /^com\.apple\.[A-Za-z0-9._-]+$/.test(args.voice) ? ["--voice", args.voice] : [];
  return run(["speak", ...voice, ...inLanguage(args.language)], args.text, ctx.signal).out;
}
