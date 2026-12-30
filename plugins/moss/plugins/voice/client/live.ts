// A talk's part of the background part: the microphone while it is on, its sound to the host half, and the voice that comes back (`src/live-mic.ts`,
// `src/live-voice.ts`). Both here, in one document, so that the system takes the voice's echo out of what the microphone hears. The host half says what is on.
import type { PluginApi } from "@waifucave/moss-plugin-sdk";
import { CUT, frames, SOUND } from "../src/frames";
import type { SpeechCues } from "../src/levels";
import { LiveMic } from "../src/live-mic";
import { LiveVoice } from "../src/live-voice";
import type { AudioContextLike, DeviceTurn } from "../src/player";
import type { PcmSource } from "../src/recorder";
import { S } from "./strings";

export interface LiveTalkDeps {
  api: PluginApi;
  audio(): AudioContextLike;
  source(): PcmSource;
  cues: SpeechCues;
  /** A talk is on: nothing else is said meanwhile. */
  on(on: boolean): void;
  changed(c: { heardBytes: number; playedBytes: number; sounding: boolean }): void;
}

export function liveTalk(d: LiveTalkDeps): { tell(state: unknown): void; close(): void } {
  const { api } = d;
  let on: { id: string; session: string; mic: LiveMic | undefined; voice: LiveVoice; out?: Promise<WritableStreamDefaultWriter<Uint8Array>> } | undefined;
  /** How the microphone of the last talk stood: a host half started anew doesn't know, and asks (`unsure`). */
  let was: { id: string; off: boolean } | undefined;
  let heardBytes = 0, playedBytes = 0, sounding = false;
  const show = (): void => d.changed({ heardBytes, playedBytes: playedBytes + (on?.voice.played ?? 0), sounding });

  const end = (): void => {
    const was = on;
    on = undefined;
    if (was === undefined) return;
    was.mic?.stop();
    was.voice.close();
    playedBytes += was.voice.played;
    void was.out?.then((w) => w.close()).catch(() => undefined);
    d.on(false);
    show();
  };

  const begin = (id: string, session: string): void => {
    end();
    d.on(true);
    const voice = new LiveVoice({
      audio: d.audio, take: (): Promise<DeviceTurn> => api.turns.take("device/speech", { limitMs: 600_000, note: session }),
      cues: { frames: (f, now) => d.cues.frames(session, f, now), cut: () => d.cues.cut(session) },
      changed: (s) => { sounding = s; show(); },
    });
    on = { id, session, mic: undefined, voice };
  };

  /** Nobody took the sound. A host half that went, or was started anew, has no talk and can't say so: it is asked, and what doesn't answer has none either. */
  let asking = false;
  const still = (id: string): void => {
    if (asking) return;
    asking = true;
    void Promise.resolve(api.host.call<{ talk?: unknown; phase?: unknown } | null>("talkNow", {})).then((s) => s?.talk === id && s.phase !== "over", () => false).then((is) => {
      asking = false;
      if (!is && on?.id === id) end();
    });
  };

  /** The device is open only while the person is heard. */
  const listen = (): void => {
    if (on === undefined || on.mic !== undefined) return;
    const { id, session } = on;
    const mic = new LiveMic({
      source: d.source(), take: () => api.turns.take("device/microphone", { limitMs: 600_000, note: session }),
      sound: (pcm) => {
        heardBytes += pcm.length;
        show();
        const me = on;
        if (me?.id !== id || me.mic !== mic) return;
        me.out ??= api.streams.open("live-mic", { meta: { talk: id } }).then((w) => w.getWriter());
        void me.out.then((w) => on === me && me.mic === mic ? w.write(pcm) : undefined).catch(() => { if (on === me) { delete me.out; still(id); } });
      },
      failed: (denied) => { void Promise.resolve(api.host.call("talkFailed", { talk: id, why: denied ? S.holdDenied : S.dictationRefused })).catch(() => undefined); },
    });
    on.mic = mic;
    void mic.run();
  };

  const accepting = api.streams.accept("live-voice", (stream, meta) => {
    void (async () => {
      for await (const { kind, body } of frames(stream)) {
        if (on === undefined || on.id !== meta.talk) return;
        if (kind === SOUND) on.voice.push(body);
        else if (kind === CUT) on.voice.cut();
        show();
      }
    })().catch(() => undefined);
  });

  return {
    tell(state) {
      const s = (state ?? {}) as { talk?: unknown; session?: unknown; phase?: unknown; muted?: unknown; unsure?: unknown; phone?: unknown; none?: unknown };
      if (s.none === true) return end();
      // The phone holds both audio devices. Do not start a second microphone or speaker here.
      if (s.phone === true) { if (on !== undefined) end(); return; }
      if (typeof s.talk !== "string" || typeof s.session !== "string") return;
      if (s.phase === "over") { if (on?.id === s.talk) end(); return; }
      if (s.unsure !== true) was = { id: s.talk, off: s.muted === true };
      // Only a microphone that was surely on is opened again.
      else if (was?.id === s.talk && !was.off) void Promise.resolve(api.host.call("talkStays", { talk: s.talk })).catch(() => undefined);
      if (on?.id !== s.talk) begin(s.talk, s.session);
      if (s.muted !== true) listen();
      else if (on?.mic !== undefined) { on.mic.stop(); on.mic = undefined; }
    },
    close() { accepting(); end(); },
  };
}
