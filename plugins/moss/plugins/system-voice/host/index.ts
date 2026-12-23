// This Mac's voice, a provider of MOSS Voice's (`moss.voice.providers`, spec §6.6): macOS's own recogniser and its own voice, through one small program of this
// plugin's (`mac/main.swift`, built into `bin/moss-voice` by the release). It needs no key and no account, it works without the internet, and nothing said or
// spoken leaves the Mac. It opens no microphone and no loudspeaker: the sound comes from MOSS Voice and goes back to it.
//
// macOS keeps the model of each language it writes down itself. One that isn't on the Mac yet comes from Apple at the first dictation, once.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { HandlerContext } from "@waifucave/moss-plugin-sdk";

export const PROGRAM = join(import.meta.dir, "..", "bin", "moss-voice");
type Answer = { text?: string; ready?: boolean; why?: string; language?: string; error?: string; detail?: string; with?: string };
type Run = (args: readonly string[], input: Uint8Array | string, signal?: AbortSignal) => { out: ReadableStream<Uint8Array>; exited: Promise<number> };

const program: Run = (args, input, signal) => {
  const p = Bun.spawn([PROGRAM, ...args], { stdin: typeof input === "string" ? new TextEncoder().encode(input) : input, stdout: "pipe", stderr: "ignore", env: { HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "/tmp", LANG: "en_US.UTF-8" }, ...(signal !== undefined ? { signal } : {}) });
  return { out: p.stdout, exited: p.exited };
};
let run: Run = program;
let there = (): boolean => existsSync(PROGRAM);
/** Test seam: what stands for the program (undefined: the program; null: a copy of MOSS without one). */
export function setProgram(r: Run | null | undefined): void {
  run = r ?? program;
  there = r === null ? () => false : r === undefined ? () => existsSync(PROGRAM) : () => true;
  fetching.clear();
  older = false;
}

async function ask(args: readonly string[], input: Uint8Array | string = "", signal?: AbortSignal): Promise<Answer> {
  try {
    return JSON.parse(await new Response(run(args, input, signal).out).text()) as Answer;
  } catch {
    return { error: "failed" };
  }
}
const inLanguage = (l: unknown): string[] => (typeof l === "string" && /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/.test(l) ? ["--language", l] : []);

/** Whether macOS can write down the person's language. A model that isn't here yet counts as ready: it comes at the first dictation. */
export async function ready(args?: { language?: unknown }): Promise<{ ready: boolean; why?: string }> {
  if (!there()) return { ready: false, why: "its program isn't in this copy of MOSS" };
  const language = inLanguage(args?.language);
  let a: Answer = older ? {} : await ask(["ready", ...language], "", AbortSignal.timeout(4_000));
  // The newer recogniser may not even answer that; the older one still can.
  if (typeof a.ready !== "boolean") a = await ask(["ready", ...language, "--with", "dictation"], "", AbortSignal.timeout(4_000));
  if (a.ready === true || a.why === "model" || a.why === "downloading") return { ready: true };
  return { ready: false, why: a.why === "language" ? "macOS doesn't write down this Mac's language; choose another under The language you speak" : "macOS doesn't offer it on this Mac" };
}

/** One fetch at a time for each recogniser and language, whoever waits for it. */
const fetching = new Map<string, Promise<Answer>>();
/** The newer recogniser didn't work here: the older one is asked at once from now on. */
let older = false;
/** How long the newer one may take over a phrase, and over fetching a language, before the older one is asked. */
export const NEWER_MS = { listen: 20_000, install: 75_000 };

/** One of macOS's two recognisers over the recording, its language fetched first when it isn't here. */
async function hear(audio: Uint8Array, args: readonly string[], signal: AbortSignal | undefined, limit?: { listen: number; install: number }): Promise<Answer> {
  const within = (ms: number | undefined): AbortSignal | undefined => {
    const all = [...(signal !== undefined ? [signal] : []), ...(ms !== undefined ? [AbortSignal.timeout(ms)] : [])];
    return all.length > 0 ? AbortSignal.any(all) : undefined;
  };
  const a = await ask(["listen", ...args], audio, within(limit?.listen));
  if (a.error !== "model") return a;
  const key = args.join(" ");
  const fetched = fetching.get(key) ?? ask(["install", ...args], "", limit !== undefined ? AbortSignal.timeout(limit.install) : undefined).finally(() => fetching.delete(key));
  fetching.set(key, fetched);
  if ((await fetched).ready !== true) return { ...a, error: "fetch" };
  return ask(["listen", ...args], audio, within(limit?.listen));
}

export async function listen(args: { audio?: Uint8Array; format: string; language?: unknown }, ctx: Pick<HandlerContext, "signal">): Promise<{ text: string }> {
  if (!(args.audio instanceof Uint8Array) || args.format !== "pcm16-16k") throw new Error("this Mac writes down a 16 kHz recording");
  const language = inLanguage(args.language);
  const old = [...language, "--with", "dictation"];
  let a = older ? await hear(args.audio, old, ctx.signal) : await hear(args.audio, language, ctx.signal, NEWER_MS);
  // The newer recogniser failed, took too long or heard nothing where MOSS Voice heard a voice: the older one gets the same recording. No answer at all counts
  // as the newer one's too. The log says which and why, never a word of what was said.
  if (!older && a.with !== "dictation" && a.error !== "language" && (typeof a.text !== "string" || a.text === "") && !ctx.signal.aborted) {
    const why = a.text === "" ? "heard nothing" : a.error === "fetch" ? "couldn't fetch the language" : a.detail !== undefined ? `failed (${a.detail})` : "gave no answer";
    console.error(`system-voice: macOS's newer recogniser ${why}; the older one is asked`);
    const b = await hear(args.audio, old, ctx.signal);
    if (a.text !== "" && typeof b.text === "string") older = true;
    console.error(`system-voice: the older recogniser ${typeof b.text !== "string" ? `failed too (${b.error ?? "no answer"})` : b.text === "" ? "heard nothing either" : "wrote it down"}`);
    if (typeof b.text === "string") a = b;
  }
  if (typeof a.text === "string") return { text: a.text };
  if (a.error === "fetch") throw new Error("macOS fetches its language model from Apple the first time, and that didn't work: is this Mac online?");
  throw new Error(a.error === "language" ? "macOS doesn't write down this language" : "macOS couldn't write it down");
}

/** `voice`: one of the Mac's by its identifier; anything else is the Mac's own choice for the language. */
export async function speak(args: { text: string; voice?: string; language?: unknown; format?: string }, ctx: Pick<HandlerContext, "signal">): Promise<ReadableStream<Uint8Array>> {
  if (args.format !== undefined && args.format !== "pcm16-24k") throw new Error(`"${args.format}" isn't a format this Mac speaks in`);
  if (!there()) throw new Error("its program isn't in this copy of MOSS");
  const voice = typeof args.voice === "string" && /^com\.apple\.[A-Za-z0-9._-]+$/.test(args.voice) ? ["--voice", args.voice] : [];
  return run(["speak", ...voice, ...inLanguage(args.language)], args.text, ctx.signal).out;
}
