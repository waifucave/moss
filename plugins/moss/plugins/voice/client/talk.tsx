// MOSS Voice's one button: a click dictates, holding it talks.
//
// Dictation, in a box that takes words (`insert`, the `composer.action` spot gives it): a click opens the microphone and the words appear where the cursor is,
// phrase by phrase at each pause (`src/dictation.ts`); another click or Escape stops it. Nothing is sent. It works before there is a session too.
//
// Talking: its own entry in the composer's buttons (`composer.action`, key `voice`), at work only
// while somebody would hear it; where nobody does for a coding session it stands dimmed, and a press says why and leads to Settings, Voice (`listens`, read again whenever this plugin's settings change, the voice picked in
// Settings changes, or a provider comes or goes).
//
// While a session's answer is said aloud, a click stops the voice instead (`data-voice-talk="speaking"`), and holding it talks over it.
//
// In MOSS Code the session takes the bot's place: held, the words go to it as the person's message, and the host half is told (`talked`), so that this one
// answer is said aloud.
//
// Held (the mouse, or Space or Enter while it has the focus): it takes the device's microphone turn
// (`device/microphone`), records 16 kHz PCM (`src/recorder.ts`: the real microphone through the `microphone` capability,
// a generated clip in a test or acceptance build) and streams it to its host half (`streams.open("talk")`), which holds
// the player meanwhile. Released: the stream ends, the host half has the voice picked write it down (`heard`), and the
// words go to the bot as the user's message (`useUserSend`): the app counts it as the user's because main saw this
// frame's press and release, for one send within 30 s of the release.
//
// What is sent is the voice's words made one plain line (`spokenText`: control characters collapsed as the SDK's
// `plainLine` does) and cut to TALK_TEXT_MAX characters, never refused for its length (a hold is at most a minute).
//
// From the keyboard: Ctrl+Shift+Space anywhere in the window (this plugin's held key binding, `push-to-talk`, which its
// host half passes on as `talk-down`, `talk-up` and `talk-cancel`) holds it the same way: the key's down starts (a repeat
// does nothing), its release ends it and the words go once, and a cancel (the window let go of the hold, never the user)
// drops it as a lost pointer does; the chord never types. The release main saw counts as the user's for this
// plugin's documents, as the button's own press and release do. Of several talk buttons it is the one nearest the focus
// (in the composer being typed in), else the first.
//
// It never sticks on: a hold that ends without the user's release (the window losing the focus or going hidden, the button
// losing the focus, the pointer cancelled, the button going away, the stream refusing a piece, or the host half's minute
// passing) is dropped: the microphone closes (every track ends), the stream is aborted, the turn is let go, and nothing is sent.
//
// A test or acceptance build marks its counters on the document's root (`data-voice-talk-*`).
import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EntryProps } from "@waifucave/moss-plugin-sdk";
import { MossIcon, useOpen, usePluginApi, useUserSend } from "@waifucave/moss-plugin-sdk/ui";
import type { BotRef } from "./local";
import { S } from "./strings";
import { Dictation } from "../src/dictation";
import { spokenText } from "../src/plain";
import { defaultSource, testBuild, type PcmHandle, type PcmSource } from "../src/recorder";

export { spokenText, TALK_TEXT_MAX } from "../src/plain";

/** The device turn a recording holds (P2). */
export const DEVICE_MICROPHONE = "device/microphone";
const PROVIDERS = "moss.voice.providers";
const MODES = "moss.voice.modes";
/** The host half's TALK_MAX_BYTES (60 s of 16 kHz 16-bit mono). */
const TALK_LIMIT_BYTES = 60 * 16_000 * 2;

/** The host half's limit on a recording (TALK_MAX_BYTES: 60 s of 16 kHz PCM), and the little past it the button waits
 *  before it closes the microphone itself, should the stream not have refused a piece by then. */
export const TALK_LIMIT_MS = 60_000;
export const TALK_GRACE_MS = 2_000;

let made: PcmSource | undefined;
/** Test seam: the next recordings' source (undefined: the build's own). */
export function setTalkSource(source: PcmSource | undefined): void {
  made = source;
}

let limitAfter: number | undefined;
/** Test seam: when the backstop closes a hold that is still held (undefined: TALK_LIMIT_MS + TALK_GRACE_MS). */
export function setTalkLimit(ms: number | undefined): void {
  limitAfter = ms;
}

let count = 0;
const nextId = (): string => `talk_${Date.now().toString(36)}_${(++count).toString(36)}`;

/** The microphone is somebody else's when its turn doesn't come within this: who waited longer would speak to nobody. */
export const TAKE_MS = 2_000;

/** The microphone's turn, or a refusal when it doesn't come soon; one that comes later is let go at once. */
async function soon<T extends { done(): Promise<void> | void }>(take: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const turn = await Promise.race([take, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), TAKE_MS); })]).finally(() => clearTimeout(timer));
  if (turn !== undefined) return turn;
  void take.then((late) => late.done()).catch(() => undefined);
  throw new Error("something else has the microphone");
}

/** Pressed for longer than this, the button is held (talking); shorter, it was a click (dictation). */
export const HOLD_MS = 250;

/** The talk buttons shown in this document, for the key binding to pick one. */
const shown = new Set<HTMLElement>();

/** How deep the nearest element holding both `el` and the focus is (the focus's own composer is the deepest). */
function nearFocus(el: HTMLElement): number {
  const focus = typeof document !== "undefined" ? document.activeElement : null;
  if (focus === null) return 0;
  let at: Node | null = el;
  while (at !== null && !at.contains(focus)) at = at.parentNode;
  let depth = 0;
  for (let n: Node | null = at; n !== null; n = n.parentNode) depth++;
  return depth;
}

/** The talk button the key binding holds: the one nearest the focus, else the first in the document. */
function keyButton(): HTMLElement | undefined {
  let best: HTMLElement | undefined;
  let bestDepth = -1;
  const inOrder = [...shown].sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  for (const el of inOrder) {
    const d = nearFocus(el);
    if (d > bestDepth) [best, bestDepth] = [el, d];
  }
  return best;
}

/** Whether a hold was dropped (read after each wait: another handler may have dropped it meanwhile). */
const gone = (r: Rec): boolean => r.dropped === true;

type Phase = "idle" | "listening" | "hearing";

/** One recording: its stream's writer, its source, its turn; `released` once the user let go. */
interface Rec {
  id: string;
  released: boolean;
  /** Whom it is said to, and the box beside it: as it began, wherever the window has gone since. */
  to: string | undefined;
  into: ((words: string) => void) | undefined;
  /** Ended without the user's release: nothing is sent. */
  dropped?: boolean;
  writer?: WritableStreamDefaultWriter<Uint8Array>;
  handle?: PcmHandle;
  turn?: { done(): Promise<void> | void };
  /** The backstop at the host half's limit. */
  limit?: ReturnType<typeof setTimeout>;
}

/** A press that isn't yet a click or a hold (`timer`), or a hold: `dictating` where there is nobody to talk to. */
interface Press { timer?: ReturnType<typeof setTimeout> | undefined; dictating?: true; click?: true }

export interface TalkProps {
  bot?: BotRef;
  /** Absent in MOSS Code's new session page. */
  session?: string;
  /** Puts words where the cursor is in the box beside the button. */
  insert?: (words: string) => void;
}

/** The button where nobody writes it down: dimmed; a press says why, and from there one more opens Settings, Voice. */
function Off({ why: reason }: { why: string }) {
  const why = saidWords(reason);
  const api = usePluginApi();
  const open = useOpen();
  const [said, setSaid] = useState(false);
  return (
    <span className="cl-voice-talk" data-voice-talk="off">
      <button type="button" className="cl-voice-talk__button" aria-label={S.dictateNot} title={why} aria-expanded={said} onMouseDown={(e) => e.preventDefault()} onClick={() => setSaid(!said)}>
        <MossIcon name="microphone" size={18} />
      </button>
      {said && <span className="cl-voice-talk__note" role="note" title={why}>{why}</span>}
      {said && <button type="button" className="cl-voice-talk__open" onClick={() => void open({ kind: "settings", section: `${api.plugin.id}#settings` }).catch(() => undefined)}>{S.openVoice}</button>}
    </span>
  );
}

export function TalkButton({ props }: EntryProps<TalkProps>) {
  const api = usePluginApi();
  const send = useUserSend();
  const bot = props.bot?.id;
  const session = props.session;
  // Whom it listens for: the host half tells a bot's conversation from a coding session.
  const whom = useMemo(() => ({ ...(bot !== undefined ? { bot } : {}), ...(session !== undefined ? { session } : {}) }), [bot, session]);
  const insert = useRef(props.insert);
  insert.current = props.insert;
  const dictates = props.insert !== undefined;
  const dictation = useRef<Dictation | undefined>(undefined);
  const pressed = useRef<Press | undefined>(undefined);
  const [mode, setMode] = useState<"dictate" | "talk">("talk");
  const [listens, setListens] = useState<boolean | { why: string }>(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [note, setNote] = useState<string | undefined>(undefined);
  /** Writing it down takes long. */
  const [slow, setSlow] = useState(false);
  // A press made while the last words are still being written down: it begins as soon as they are, if it is still held then; let go before that,
  // the person is told to hold again.
  const next = useRef(false);
  const [waited, setWaited] = useState<"held" | "let-go">();
  const begin = useRef<() => Promise<void>>(undefined);
  /** The recording before is done with, however it ended: a press that waited for it begins now, if it is still held. */
  const after = useCallback(() => {
    const again = next.current;
    next.current = false;
    setWaited(undefined);
    if (again) void begin.current?.();
  }, []);
  /** What is being said now, as far as a listener that takes it live has written it down. */
  const [words, setWords] = useState("");
  const newest = useRef<string | undefined>(undefined);
  useEffect(() => {
    const off = api.host.on("words", (data) => {
      const w = data as { utterance?: unknown; text?: unknown } | null | undefined;
      if (w?.utterance === newest.current && typeof w?.text === "string") setWords(w.text);
    });
    return () => off();
  }, [api]);
  /** This recording is the one whose words are shown; undefined: none. */
  const showing = useCallback((utterance: string | undefined) => { newest.current = utterance; if (live.current) setWords(""); }, []);
  /** This coding session's answer is being said aloud. */
  const [speaks, setSpeaks] = useState(false);
  useEffect(() => {
    if (!dictates || session === undefined) return;
    let on = true;
    const heard = (data: unknown): void => {
      const who = (data as { who?: unknown } | null | undefined)?.who;
      if (on && Array.isArray(who)) setSpeaks(who.includes(session));
    };
    const off = api.host.on("sounding", heard);
    void Promise.resolve(api.host.call("sounding", {})).then(heard, () => undefined);
    return () => { on = false; off(); setSpeaks(false); };
  }, [api, dictates, session]);
  /** This session's answer couldn't be said aloud, and why. */
  useEffect(() => {
    if (session === undefined) return;
    const off = api.host.on("unsaid", (data) => {
      const d = data as { session?: unknown; why?: unknown } | null | undefined;
      if (d?.session === session && typeof d.why === "string") setNote(d.why);
    });
    return () => off();
  }, [api, session]);
  /** The recording now. */
  const current = useRef<Rec | undefined>(undefined);
  /** Mounted: a dropped hold's state is set only then. */
  const live = useRef(true);
  /** This button's element, while it shows. */
  const self = useRef<HTMLSpanElement | null>(null);
  /** The hold now is the key binding's (only its release ends it). */
  const byKey = useRef(false);

  useEffect(() => {
    let live = true;
    // The newest question's answer counts: a no takes longer than a yes, as every provider is asked why, and may come after the yes of a later one.
    let turn = 0;
    const read = (): void => {
      const mine = ++turn;
      const say = (on: typeof listens): void => { if (live && mine === turn) setListens(on); };
      void Promise.resolve(api.host.call<boolean | { why?: unknown }>("listens", whom)).then(
        (on) => say(on === true ? true : typeof on === "object" && typeof on?.why === "string" ? { why: on.why } : false), () => say(false));
    };
    // What decides it is this plugin's own: its settings, the voice picked, its providers. No window focus needed.
    // Subscribe first, then read (a change between the read's answer and the subscription taking effect would be lost).
    const offs = [api.settings.watch(null, read), api.points.onActive(MODES, read), api.points.watch(PROVIDERS, read), api.points.watch(MODES, read)];
    read();
    return () => {
      live = false;
      for (const off of offs) void Promise.resolve(off).then((f) => (typeof f === "function" ? f() : undefined), () => undefined);
    };
  }, [api, whom]);

  const mark = useCallback((what: Record<string, string | number>) => {
    if (!testBuild() || typeof document === "undefined") return;
    const d = document.documentElement.dataset as Record<string, string | undefined>;
    for (const [k, v] of Object.entries(what)) d[k] = String(v);
  }, []);

  /** What a recording was heard as, however long that takes: the host half answers in good time that it is still at it, and is asked again. */
  const hearing = useCallback(async (utterance: string): Promise<{ text?: string; note?: string }> => {
    try {
      for (;;) {
        const r = await api.host.call<{ text?: string; note?: string; waiting?: true } | undefined>("heard", { utterance });
        if (r?.waiting !== true) return r ?? {};
        if (live.current) setSlow(true);
      }
    } finally {
      if (live.current) setSlow(false);
      if (newest.current === utterance) showing(undefined);
    }
  }, [api, showing]);

  /** The user let go: the recording ends, its words are heard, and they go to the bot as the user's message. */
  const finish = useCallback(async (rec: Rec) => {
    if (rec.limit !== undefined) clearTimeout(rec.limit);
    rec.handle?.stop();
    try {
      await rec.writer?.close();
    } catch {
      /* the stream already ended */
    }
    await Promise.resolve(rec.turn?.done()).catch(() => undefined);
    if (rec.writer === undefined) {
      if (current.current === rec) current.current = undefined;
      setPhase("idle");
      after();
      return;
    }
    setPhase("hearing");
    const r: { text?: string; note?: string } = await hearing(rec.id).catch((err: unknown) => ({ note: err instanceof Error ? err.message : String(err) }));
    if (current.current === rec) current.current = undefined;
    setPhase("idle");
    const text = typeof r?.text === "string" ? spokenText(r.text) : "";
    if (text === "") setNote(r?.note ?? S.talkNothing);
    after();
    if (text !== "") {
      if (send === undefined) return setNote(S.talkNoSend);
      // One send after this frame's press and release (the app's 30 s allowance).
      const { to, into } = rec;
      if (to === undefined) return;
      await Promise.resolve(api.host.call("talked", { session: to })).catch(() => undefined);
      await send({ session: to }, { text }).catch(() => {
        // Not lost: they stand in the box, for him to send.
        into?.(text);
        setNote(into === undefined ? S.talkRefused : S.talkInBox);
      });
    }
  }, [api, send, hearing, after]);

  /** A hold that ended without the user's release: closed, nothing heard, nothing sent. */
  const drop = useCallback((rec: Rec, why?: string) => {
    if (rec.dropped === true) return;
    rec.dropped = true;
    rec.released = true;
    if (rec.limit !== undefined) clearTimeout(rec.limit);
    rec.handle?.stop();
    void rec.writer?.abort("the hold ended without a release").catch(() => undefined);
    void Promise.resolve(rec.turn?.done()).catch(() => undefined);
    if (current.current === rec) current.current = undefined;
    if (newest.current === rec.id) showing(undefined);
    if (live.current) {
      setPhase("idle");
      setNote(why);
    }
  }, [showing]);

  const start = useCallback(async () => {
    if (current.current !== undefined) {
      if (current.current.released) {
        next.current = true;
        setWaited("held");
      }
      return;
    }
    const rec: Rec = { id: nextId(), released: false, to: session, into: insert.current };
    current.current = rec;
    showing(rec.id);
    setNote(undefined);
    setMode("talk");
    setPhase("listening");
    mark({ voiceTalkBytes: 0 });
    let opening = false;
    try {
      // One recording at a time on this device.
      rec.turn = await soon(api.turns.take(DEVICE_MICROPHONE, { limitMs: 70_000, note: bot ?? "a coding session" }));
      if (gone(rec)) return void rec.turn.done();
      if (rec.released) return void finish(rec);
      const writable = await api.streams.open("talk", { meta: { ...whom, utterance: rec.id } });
      rec.writer = writable.getWriter();
      if (gone(rec)) return void rec.writer.abort("the hold ended without a release").catch(() => undefined);
      if (rec.released) return void finish(rec);
      const source = made ?? defaultSource();
      // The host half takes at most a minute: past it (and a little), the microphone closes even if the user still holds.
      rec.limit = setTimeout(() => drop(rec, S.talkTooLong), limitAfter ?? TALK_LIMIT_MS + TALK_GRACE_MS);
      let bytes = 0;
      const starts = Number((typeof document !== "undefined" ? document.documentElement.dataset.voiceTalkStarts : undefined) ?? 0) + 1;
      mark({ voiceTalkStarts: starts, voiceTalkSource: made !== undefined ? "test" : testBuild() ? "clip" : "mic", voiceTalkBytes: 0 });
      opening = true;
      rec.handle = await source({
        chunk: (pcm) => {
          bytes += pcm.length;
          mark({ voiceTalkBytes: bytes });
          // A piece the stream refuses (the host half cut it at its minute, or it ended) ends the recording: the
          // microphone closes at once, not when the user lets go.
          void rec.writer?.write(pcm).catch(() => { if (!rec.released) drop(rec, bytes > TALK_LIMIT_BYTES ? S.talkTooLong : S.talkCut); });
        },
        end: () => {
          rec.released = true;
          void finish(rec);
        },
      });
      if (gone(rec) || rec.released) rec.handle.stop();
    } catch (err) {
      if (rec.limit !== undefined) clearTimeout(rec.limit);
      rec.handle?.stop();
      void rec.writer?.abort(err instanceof Error ? err.message : "the recording didn't start").catch(() => undefined);
      await Promise.resolve(rec.turn?.done()).catch(() => undefined);
      if (current.current === rec) current.current = undefined;
      // Dropped before: that was told, and another may be on by now.
      if (gone(rec)) return;
      setPhase("idle");
      // The microphone itself not opening is said as a click says it.
      setNote(opening && rec.handle === undefined ? S.dictationRefused : S.talkRefused);
      after();
    }
  }, [api, bot, session, whom, finish, drop, mark, showing, after]);
  begin.current = start;

  const end = useCallback(() => {
    if (next.current) {
      next.current = false;
      setWaited("let-go");
      return;
    }
    const rec = current.current;
    if (rec === undefined || rec.released) return;
    rec.released = true;
    // Not open yet: `start` finishes it as soon as it is.
    if (rec.writer !== undefined) void finish(rec);
  }, [finish]);

  /** Not a release: the hold is dropped. */
  const cancel = useCallback(() => {
    if (next.current) {
      next.current = false;
      setWaited(undefined);
    }
    const rec = current.current;
    if (rec !== undefined && !rec.released) drop(rec, S.talkStopped);
  }, [drop]);

  const dictate = useCallback(() => {
    if (current.current !== undefined || dictation.current !== undefined) {
      if (current.current?.released === true) setWaited("let-go");
      return;
    }
    setNote(undefined);
    setMode("dictate");
    mark({ voiceTalkSource: made !== undefined ? "test" : testBuild() ? "clip" : "mic", voiceTalkBytes: 0 });
    const source = made ?? defaultSource();
    const into = insert.current;
    let bytes = 0;
    const d: Dictation = new Dictation({
      source: (sink) => source({ chunk: (pcm) => { mark({ voiceTalkBytes: (bytes += pcm.length) }); sink.chunk(pcm); }, end: () => sink.end() }),
      take: async () => {
        const turn = await soon(api.turns.take(DEVICE_MICROPHONE, { limitMs: 600_000, note: "dictation" }));
        // No voice speaks into the microphone: an open stream says so to the host half, and ends by itself should this window go.
        const still = await api.streams.open("talk", { meta: { utterance: nextId(), dictating: true } }).then((s) => s.getWriter(), () => undefined);
        return { lost: turn.lost, done: () => { void still?.close().catch(() => undefined); return turn.done(); } };
      },
      open: async (utterance) => {
        showing(utterance);
        return (await api.streams.open("talk", { meta: { ...whom, utterance } })).getWriter();
      },
      heard: hearing,
      insert: (words) => into?.(words),
      changed: (now, why) => {
        if (!live.current) return;
        setPhase(now);
        if (now !== "idle") return;
        if (dictation.current === d) dictation.current = undefined;
        setNote(why);
      },
      words: { refused: S.dictationRefused, quiet: S.dictationQuiet, long: S.dictationLong },
      plain: (raw) => spokenText(raw),
      id: nextId,
    });
    dictation.current = d;
    void d.start();
  }, [api, whom, mark, hearing, showing]);

  /** Down, by mouse or key: a click or a hold, told apart by how long it lasts. */
  const press = useCallback((byKey = false) => {
    if (pressed.current !== undefined) return;
    if (dictation.current !== undefined) return dictation.current.stop();
    if (!dictates) return void start();
    // A key held with nobody to talk to is a click when it comes up: the cursor goes into the box then, not under a repeating key.
    if (byKey && session === undefined) return void (pressed.current = { click: true });
    const mine: Press = {};
    mine.timer = setTimeout(() => {
      delete mine.timer;
      if (session !== undefined) return void start();
      mine.dictating = true;
      dictate();
    }, HOLD_MS);
    pressed.current = mine;
  }, [dictates, session, start, dictate]);
  const release = useCallback(() => {
    const was = pressed.current;
    pressed.current = undefined;
    if (was?.timer !== undefined || was?.click === true) {
      clearTimeout(was.timer);
      if (speaks) return void Promise.resolve(api.host.call("stop", { bot: session })).catch(() => undefined);
      return dictate();
    }
    if (was?.dictating === true) return dictation.current?.stop();
    end();
  }, [api, session, speaks, dictate, end]);
  /** The press ended without the person's letting go: no click, and a hold is dropped. A dictation goes on. */
  const letGo = useCallback(() => {
    const was = pressed.current;
    pressed.current = undefined;
    clearTimeout(was?.timer);
    cancel();
  }, [cancel]);

  // The window went to another session: a dictation ends there, and its last words still go into the box it began in; a hold is dropped.
  const at = useRef(session);
  useEffect(() => {
    if (at.current === session) return;
    at.current = session;
    dictation.current?.stop();
    letGo();
    setNote(undefined);
  }, [session, letGo]);

  // Nobody writes it down any more (a key taken away, a provider turned off): the button that would end it goes, so what is on ends now, a dictation with its last
  // words, a hold dropped.
  const hears = listens === true;
  useEffect(() => {
    if (hears) return;
    dictation.current?.stop();
    letGo();
  }, [hears, letGo]);

  // Escape stops a dictation wherever the focus is, and nothing else then: the composer's own Escape would stop the session's work.
  const dictating = mode === "dictate" && phase === "listening";
  useEffect(() => {
    if (!dictating) return;
    const escape = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      dictation.current?.stop();
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [dictating]);

  // The window losing the focus or going hidden ends a hold without a release; so does the button going away.
  useEffect(() => {
    live.current = true;
    const hidden = () => {
      if (document.visibilityState === "visible") return;
      letGo();
      // Words nobody sees appear: what was said is written down, and the microphone closes.
      dictation.current?.stop();
    };
    window.addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("blur", letGo);
      document.removeEventListener("visibilitychange", hidden);
      live.current = false;
      next.current = false;
      const rec = current.current;
      if (rec !== undefined && rec.dropped !== true) drop(rec);
      clearTimeout(pressed.current?.timer);
      pressed.current = undefined;
      dictation.current?.drop();
      dictation.current = undefined;
    };
  }, [letGo, drop]);

  // The key binding's down and release (its host half passes them on): the button nearest the focus holds.
  useEffect(() => {
    const offDown = api.host.on("talk-down", () => {
      const el = self.current;
      // (A recording being written down doesn't count: `start` keeps this hold for after it.)
      if (el === null || keyButton() !== el || current.current?.released === false || dictation.current !== undefined || (dictates && session === undefined)) return;
      byKey.current = true;
      void start();
    });
    const offUp = api.host.on("talk-up", () => {
      if (!byKey.current) return;
      byKey.current = false;
      end();
    });
    // No release of the user's: the hold is dropped (nothing heard, nothing sent).
    const offCancel = api.host.on("talk-cancel", () => {
      if (!byKey.current) return;
      byKey.current = false;
      cancel();
    });
    return () => {
      offDown();
      offUp();
      offCancel();
    };
  }, [api, dictates, session, start, end, cancel]);

  const place = useCallback((el: HTMLSpanElement | null) => {
    if (self.current !== null) shown.delete(self.current);
    self.current = el;
    if (el !== null) shown.add(el);
  }, []);

  if (typeof listens === "object") return <Off why={listens.why} />;
  if (!listens) return null;
  const says = speaks && phase === "idle";
  const label = !dictates ? S.holdToTalk : says ? S.stopSpeaking : phase === "listening" && mode === "dictate" ? S.dictationStop : session === undefined ? S.dictate : S.dictateOrTalk;
  return (
    <span className="cl-voice-talk" data-voice-talk={says ? "speaking" : phase} data-voice-mode={phase === "idle" ? undefined : mode} ref={place}>
      <button
        type="button"
        className="cl-voice-talk__button"
        aria-label={label}
        title={label}
        aria-pressed={phase === "listening"}
        // The cursor stays in the box while the mouse presses here.
        onMouseDown={dictates ? (e) => e.preventDefault() : undefined}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          press();
        }}
        onPointerUp={release}
        onPointerCancel={letGo}
        onLostPointerCapture={letGo}
        onBlur={letGo}
        onContextMenu={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if ((e.key === " " || e.key === "Enter") && !e.repeat) {
            e.preventDefault();
            press(true);
          }
        }}
        onKeyUp={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            release();
          }
        }}
      >
        {says ? <MossIcon name="stop" size={12} selected /> : <MossIcon name="microphone" size={18} />}
      </button>
      {phase !== "idle" && <span className="cl-voice-talk__status" role="status" data-words={words !== "" ? "" : undefined}>{waited === "held" ? S.talkWaitHold : waited === "let-go" ? S.talkWaitAgain : slow ? S.talkSlow : phase === "hearing" ? S.talkHearing : mode === "dictate" ? S.dictationListening : S.talkListening}</span>}
      {phase !== "idle" && words !== "" && <span className="cl-voice-talk__words" aria-hidden="true"><span>{words.slice(-300)}</span></span>}
      {phase === "idle" && note !== undefined && <span className="cl-voice-talk__note" role="note">{saidWords(note)}</span>}
    </span>
  );
}
