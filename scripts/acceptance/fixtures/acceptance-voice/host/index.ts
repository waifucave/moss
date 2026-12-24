// The acceptance voice's host half: `speak` (its entry on MOSS Voice's providers point, `moss.voice.providers`,
// answering `points.stream` with bytes) makes a 220 Hz tone as pcm16-24k (16-bit little-endian mono at 24 kHz), in three
// pieces of 0.2 s each, whatever the text; the voice `long` in five pieces of 0.5 s (a reply that sounds long enough for
// the run to do something while it plays). No key, no network: what the run asserts is that a reply became speech MOSS
// Voice's player played, not what it said.
//
// `listen` (the same entry's) is push-to-talk's other end: MOSS Voice hands it the whole recording its talk button
// streamed (`{ audio, format }`), and it answers with fixed words that say what reached it: how many bytes and in what
// format, so the run proves the recording crossed whole. No key, no network, nothing of anyone's voice.

export const SAMPLE_RATE = 24_000;
export const TONE_HZ = 220;
export const PIECES = 3;
export const PIECE_SECONDS = 0.2;
/** The voice `long`: five pieces of half a second. */
export const LONG = { pieces: 5, seconds: 0.5 };

/** One piece of the tone: `seconds` of samples from sample `start`, at three quarters of full scale. */
export function tone(start: number, seconds: number): Uint8Array {
  const n = Math.round(seconds * SAMPLE_RATE);
  const out = new Uint8Array(n * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < n; i++) view.setInt16(i * 2, Math.round(Math.sin((2 * Math.PI * TONE_HZ * (start + i)) / SAMPLE_RATE) * 0.75 * 32767), true);
  return out;
}

/** The words `listen` answers with, for a recording of `bytes` bytes. */
export const heard = (bytes: number, format: string): string => `heard ${bytes} bytes of ${format}`;

/** The `moss.voice.providers` entry's `speak`: the tone, as bytes, a piece at a time. */
export async function speak(args: { text?: unknown; voice?: unknown; format?: unknown }): Promise<AsyncIterable<Uint8Array>> {
  if (args.format !== undefined && args.format !== "pcm16-24k") throw new Error(`the acceptance voice speaks pcm16-24k, not ${String(args.format)}`);
  const [pieces, seconds] = args.voice === "long" ? [LONG.pieces, LONG.seconds] : [PIECES, PIECE_SECONDS];
  return (async function* () {
    for (let p = 0; p < pieces; p++) yield tone(p * seconds * SAMPLE_RATE, seconds);
  })();
}

/** The `moss.voice.providers` entry's `listen`: the whole recording, written down as what reached it. */
export async function listen(args: { audio?: unknown; format?: unknown }): Promise<{ text: string }> {
  if (!(args.audio instanceof Uint8Array)) throw new Error("the acceptance voice writes down a recording: its audio, as bytes");
  if (args.audio.length % 2 !== 0) throw new Error("a recording ends on a whole 16-bit sample");
  return { text: heard(args.audio.length, String(args.format)) };
}

/** What the entry `live` writes down: a word more with each 0.12 s it is handed, however the pieces fall. */
export const LIVE_WORDS = "Run the tests again and tell me which ones fail";
const takes = new Map<string, number>();

/** The entry `live`'s `live`: the words so far of a recording still being spoken, all of them at its end. */
export async function live(args: { take: string; audio?: unknown; end?: true; drop?: true }): Promise<{ text: string }> {
  if (!(args.audio instanceof Uint8Array)) throw new Error("a piece of a recording is bytes");
  const words = LIVE_WORDS.split(" ");
  const n = (takes.get(args.take) ?? 0) + args.audio.length;
  takes.set(args.take, n);
  if (args.end === true || args.drop === true) takes.delete(args.take);
  return { text: args.end === true ? `${LIVE_WORDS}.` : words.slice(0, Math.floor(n / 3_840)).join(" ") };
}

/** What the conversation `stand-in` hears in the first second of sound it is handed, and each second after that. */
export const TALK_HEARD = "Say hello to the talk";
/** What it says it cost. */
export const TALK_COST = 0.12;
/** Why the model `stops` ended. */
export const TALK_STOPPED = "The stand-in stopped by itself.";
const TALK_ASK_BYTES = 38_400;
/** An answer's half seconds: long enough for a picture in light and one in dark. */
const TALK_PIECES = 16;

interface StandIn { out: ReadableStreamDefaultController<Uint8Array>; heard: number; asked: number; said: Map<string, string>; timers: Set<ReturnType<typeof setTimeout>> }
const standIns = new Map<string, StandIn>();
/** The frames of a conversation's stream: a byte for the kind (1 sound, 0 an event as JSON), four for the length, little-endian, then the frame. */
function put(t: StandIn, kind: 0 | 1, body: Uint8Array): void {
  const f = new Uint8Array(5 + body.length);
  f[0] = kind;
  new DataView(f.buffer).setUint32(1, body.length, true);
  f.set(body, 5);
  try { t.out.enqueue(f); } catch { /* nobody reads it any more */ }
}
const say = (t: StandIn, event: Record<string, unknown>): void => put(t, 0, new TextEncoder().encode(JSON.stringify(event)));

/** The `moss.voice.conversations` entry's `talk`: it writes down the same words whatever it hears, and speaks an answer as eight seconds of the tone. No key, no network. */
export const talk = {
  async open(args: { talk: string; model?: string }): Promise<ReadableStream<Uint8Array>> {
    return new ReadableStream<Uint8Array>({
      start(out) {
        const t: StandIn = { out, heard: 0, asked: 0, said: new Map(), timers: new Set() };
        standIns.set(args.talk, t);
        // The model `stops` gives up by itself, with a reason.
        if (args.model === "stops") return void t.timers.add(setTimeout(() => { say(t, { type: "end", why: "failed", said: TALK_STOPPED }); standIns.delete(args.talk); try { out.close(); } catch { /* closed */ } }, 1_000));
        t.timers.add(setTimeout(() => say(t, { type: "ready", words: "agent", receipts: true }), 1_000));
      },
    });
  },
  async hear(args: { talk: string; audio: Uint8Array }): Promise<{ on: boolean }> {
    const t = standIns.get(args.talk);
    if (t === undefined) return { on: false };
    const before = t.heard;
    t.heard += args.audio.length;
    if (before === t.asked * TALK_ASK_BYTES) say(t, { type: "words", who: "person", text: TALK_HEARD.split(" ").slice(0, 3).join(" ") });
    if (t.heard >= (t.asked + 1) * TALK_ASK_BYTES) {
      t.asked++;
      say(t, { type: "words", who: "person", text: TALK_HEARD, settled: true });
      say(t, { type: "ask", id: `ask-${t.asked}`, text: TALK_HEARD });
    }
    return { on: true };
  },
  async answer(args: { talk: string; answer: string; text?: string; end?: boolean; drop?: boolean }): Promise<{ on: boolean }> {
    const t = standIns.get(args.talk);
    if (t === undefined) return { on: false };
    const words = (t.said.get(args.answer) ?? "") + (args.text ?? "");
    t.said.set(args.answer, words);
    if (args.text !== undefined) say(t, { type: "words", who: "voice", text: words });
    if (args.end === true) {
      for (let p = 0; p < TALK_PIECES; p++) put(t, 1, tone(p * LONG.seconds * SAMPLE_RATE, LONG.seconds));
      t.timers.add(setTimeout(() => say(t, { type: "answered", id: args.answer, how: "heard", heard: words, unheard: "" }), TALK_PIECES * LONG.seconds * 1_000));
    }
    return { on: true };
  },
  async tell(args: { talk: string; hush?: boolean; stop?: boolean; finish?: boolean }): Promise<{ on: boolean }> {
    const t = standIns.get(args.talk);
    if (t === undefined) return { on: false };
    if (args.hush === true) {
      for (const timer of t.timers) clearTimeout(timer);
      say(t, { type: "stop" });
      for (const [id, words] of t.said) say(t, { type: "answered", id, how: "interrupted", heard: words.slice(0, 5), unheard: words.slice(5) });
    }
    if (args.stop === true || args.finish === true) {
      for (const timer of t.timers) clearTimeout(timer);
      standIns.delete(args.talk);
      say(t, { type: "end", why: "closed", seconds: 1, costUsd: TALK_COST, exact: false });
      try { t.out.close(); } catch { /* closed */ }
    }
    return { on: true };
  },
};
