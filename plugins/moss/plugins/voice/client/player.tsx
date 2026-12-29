// MOSS Voice's background part (`app.background`, spec §6.6): the player. It accepts the host half's speech streams
// (`streams.accept("speech")`), plays them one at a time in the device's speech turn (`src/player.ts`), sends the
// bots' mouths to the plugins that fill its `moss.voice.speech` point (`src/levels.ts`, point messages), and hears the host half's stops and push-to-talk
// holds (`host.on`, the host half's `ui.send`) and its own "Speak replies" setting (off: what plays stops). It draws
// nothing. Both messages carry the whole state (the held utterances; each bot's stop count, which only goes up), since
// the app hands a part only the newest message of each name within a tick; on mount it asks its host half for that
// state (`ready`), which also tells the host half it now accepts speech.
//
// It also records what is said to a bot in MOSS (`src/bot-hold.ts`): MOSS opens no microphone of its own, its button and key reach the host half, which tells this
// part (`bot-down`, `bot-up`, `bot-cancel`, each with the hold's id and its bot).
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect } from "react";
import { SpeechCues } from "../src/levels";
import { BotHold } from "../src/bot-hold";
import { SpeechPlayer, type AudioContextLike } from "../src/player";
import { defaultSource, type PcmSource } from "../src/recorder";
import { liveTalk } from "./live";
import { S } from "./strings";

declare const __MOSS_TEST_BUILD__: string | false | undefined;
declare const __MOSS_ACCEPTANCE_BUILD__: string | false | undefined;

/** The device's speech turn, which every plugin that speaks takes (P2). */
export const DEVICE_SPEECH = "device/speech";
/** MOSS Voice's own point, whose fillers hear what it says and when (its mouth levels). */
export const SPEECH_POINT = "moss.voice.speech";

let made: (() => AudioContextLike) | undefined;
/** Test seam: the next players' AudioContext (undefined: the browser's). */
export function setPlayerAudio(make: (() => AudioContextLike) | undefined): void {
  made = make;
}

/** The device's microphone turn, the talk button's too. */
const MICROPHONE = "device/microphone";
/** The rate a talk hears at. */
const TALK_RATE = 24_000;
/** The host half cuts a hold at a minute; the microphone closes a little past it by itself. */
const HOLD_LIMIT_MS = 62_000;
let from: PcmSource | undefined;
/** Test seam: what the next holds record from (undefined: the build's own). */
export function setHoldSource(source: PcmSource | undefined): void {
  from = source;
}

export function Player() {
  const api = usePluginApi();
  useEffect(() => {
    // The run's counters on the document's root (test and acceptance builds only; compiled out of a real build).
    const marked = (typeof __MOSS_TEST_BUILD__ === "string" && __MOSS_TEST_BUILD__ !== "") || (typeof __MOSS_ACCEPTANCE_BUILD__ === "string" && __MOSS_ACCEPTANCE_BUILD__ !== "");
    const cues = new SpeechCues((bot, cue) => api.points.send(SPEECH_POINT, { bot, ...cue }));
    // Whose voice sounds now, for the button that can stop it.
    let sounds = "";
    const show = (): void => {
      const who = player.counters().speaking;
      if (who.join() !== sounds) {
        sounds = who.join();
        void Promise.resolve(api.host.call("sounding", { who })).catch(() => undefined);
      }
      if (!marked || typeof document === "undefined") return;
      const c = player.counters();
      const d = document.documentElement.dataset;
      d.voicePieces = String(c.pieces);
      d.voiceFrames = String(c.frames);
      d.voiceSpeaking = c.speaking.join(",");
      d.voiceOverlap = String(c.overlap);
      d.voiceCut = String(c.cut);
      d.voiceCues = String(cues.sent);
      d.voiceSpans = JSON.stringify(c.spans);
    };
    const player: SpeechPlayer = new SpeechPlayer({
      audio: made ?? (() => new AudioContext({ sampleRate: 48_000 }) as unknown as AudioContextLike),
      take: (bot) => api.turns.take(DEVICE_SPEECH, { limitMs: 600_000, note: bot }),
      cues,
      changed: show,
    });
    show();
    const accepting = api.streams.accept("speech", (stream, meta) => {
      const bot = typeof meta.bot === "string" ? meta.bot : undefined;
      const id = typeof meta.utterance === "string" ? meta.utterance : undefined;
      if (bot === undefined || id === undefined || !player.begin({ bot, id, asked: meta.asked === true, next: meta.next === true, written: meta.written === true })) {
        void stream.cancel("not played").catch(() => undefined);
        return;
      }
      const reader = stream.getReader();
      void (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // Stopped or replaced: the rest isn't wanted, and the host half's provider call ends with it.
          if (player.gone(id)) return void (await reader.cancel("stopped").catch(() => undefined));
          player.push(id, value);
        }
        player.end(id);
      })().catch(() => player.end(id));
    });
    // The host half's controls, as state: the utterances push-to-talk holds now, and each bot's stop count.
    const held = new Set<string>();
    const holds = (data: unknown): void => {
      const now = new Set(Array.isArray((data as { utterances?: unknown } | null)?.utterances) ? (data as { utterances: unknown[] }).utterances.filter((u): u is string => typeof u === "string") : []);
      for (const u of [...held]) if (!now.has(u)) { held.delete(u); player.hold(u, false); }
      for (const u of now) if (!held.has(u)) { held.add(u); player.hold(u, true); }
    };
    const seen = new Map<string, number>();
    const stops = (data: unknown, baseline = false): void => {
      if (typeof data !== "object" || data === null) return;
      for (const [bot, n] of Object.entries(data as Record<string, unknown>)) {
        if (typeof n !== "number" || n <= (seen.get(bot) ?? 0)) continue;
        seen.set(bot, n);
        if (!baseline) player.stop(bot);
      }
    };
    const offHolds = api.host.on("holds", holds);
    const offStops = api.host.on("stops", (d) => stops(d));
    const botHold = new BotHold({
      source: (sink) => {
        // A run waits for the whole of its generated clip.
        let bytes = 0;
        const mark = (n: number): void => { bytes += n; if (marked && typeof document !== "undefined") document.documentElement.dataset.voiceHoldBytes = String(bytes); };
        mark(0);
        return (from ?? defaultSource())({ chunk: (pcm) => { mark(pcm.length); sink.chunk(pcm); }, end: () => sink.end() });
      },
      take: (bot) => api.turns.take(MICROPHONE, { limitMs: 70_000, note: bot }),
      open: async (id, bot) => (await api.streams.open("talk", { meta: { bot, utterance: id } })).getWriter(),
      opened: (id) => void Promise.resolve(api.host.call("botHoldOpened", { id })).catch(() => undefined),
      failed: (id, why, denied) => void Promise.resolve(api.host.call("botHoldFailed", { id, why, ...(denied ? { denied } : {}) })).catch(() => undefined),
      words: { refused: S.dictationRefused, denied: S.holdDenied, cut: S.talkCut, tooLong: S.talkTooLong, stopped: S.talkStopped },
      limitMs: HOLD_LIMIT_MS,
    });
    // A talk with a session: its own microphone and voice, and nothing else is said while it is on.
    let talking = false, speaks = true;
    const muted = (): void => player.setMuted(!speaks || talking);
    const live = liveTalk({
      api, cues, audio: made ?? (() => new AudioContext({ sampleRate: 48_000 }) as unknown as AudioContextLike), source: () => from ?? defaultSource(TALK_RATE),
      on: (on) => { talking = on; muted(); },
      changed: (c) => {
        if (!marked || typeof document === "undefined") return;
        const d = document.documentElement.dataset;
        d.voiceTalkHeard = String(c.heardBytes);
        d.voiceTalkPlayed = String(c.playedBytes);
        d.voiceTalkSounding = String(c.sounding);
      },
    });
    let told = 0;
    const offTalk = api.host.on("talk", (s) => { told++; live.tell(s); });
    const holdOf = (d: unknown): { id: string; bot: string } | undefined => {
      const { id, bot } = (d ?? {}) as { id?: unknown; bot?: unknown };
      return typeof id === "string" && typeof bot === "string" ? { id, bot } : undefined;
    };
    const offHold = [
      api.host.on("bot-down", (d) => { const h = holdOf(d); if (h !== undefined) botHold.down(h.id, h.bot); }),
      api.host.on("bot-up", (d) => { const h = holdOf(d); if (h !== undefined) botHold.up(h.id); }),
      api.host.on("bot-cancel", (d) => { const h = holdOf(d); if (h !== undefined) botHold.cancel(h.id); }),
    ];
    let here = true;
    /** Its state now, from the beginning: a host half started anew counts from nothing, and knows of no talk and no hold. */
    const begin = (): void => {
      const before = told;
      void Promise.resolve(api.host.call<{ holds?: unknown; stops?: unknown; talk?: unknown }>("ready", {})).then((s) => {
        if (!here || s === undefined || s === null) return;
        // What it said of a talk meanwhile is newer.
        if (told === before) live.tell(s.talk ?? { none: true });
        seen.clear();
        stops(s.stops, true);
        holds({ utterances: s.holds });
      }, () => undefined);
    };
    const offFresh = api.host.on("fresh", begin);
    begin();
    const mute = (): void => void api.settings.get<boolean>("speakReplies").then((on) => { if (here) { speaks = on !== false; muted(); } }, () => undefined);
    // Subscribe first, then read (a change between the read's answer and the subscription taking effect would be lost).
    const offMute = api.settings.watch("speakReplies", mute);
    mute();
    return () => {
      here = false;
      offTalk();
      offFresh();
      live.close();
      accepting();
      offHolds();
      offStops();
      offMute();
      for (const off of offHold) off();
      botHold.cancel();
      player.stopAll();
      cues.close();
    };
  }, [api]);
  return null;
}
