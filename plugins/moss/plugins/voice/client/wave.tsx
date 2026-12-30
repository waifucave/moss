// The wave beside the microphone in a coding session's box: a press opens a talk with that session (`useTalk`: the app opens one only for the part the press landed
// in, so the button is this plugin's own), another ends it; pressed in another session it moves the talk there. What the talk is at, this plugin's host half says
// (`talk`), and the button hands it to the box, which draws the line over it. That a talk is open the box knows from the engine, with or without this part.
// While nobody is set up to talk through, a press opens Settings, Voice at that choice instead.
import { useCallback, useEffect, useRef, useState } from "react";
import type { EntryProps, OpenTalk } from "@waifucave/moss-plugin-sdk";
import { MossIcon, useOpen, usePluginApi, useTalk } from "@waifucave/moss-plugin-sdk/ui";
import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { S } from "./strings";

/** How the app marks a refusal of the engine's that is a sentence for the person. */
const ENGINE_SAID = "the engine said: ";

/** What the box shows of a talk beside what the engine says of it. */
export interface TalkTold {
  talk?: string;
  session?: string;
  phase?: "starting" | "listening" | "thinking" | "speaking" | "over";
  words?: { who: "person" | "voice"; text: string };
  muted?: boolean;
  why?: string;
  costUsd?: number;
  unpriced?: boolean;
  /** Opening one was refused, in a sentence. */
  refused?: string;
  onMicrophone?(on: boolean): void;
  onHush?(): void;
  onSettings?(): void;
  onAway?(): void;
}

export interface WaveProps {
  session?: string;
  /** Absent where nobody talks aloud: no button. */
  talk?: {
    /** The one that is open, as the engine says. */
    open?: OpenTalk;
    environment?: string;
    end(): void;
    tell(told: TalkTold | undefined): void;
  };
}

const said = (err: unknown): string => {
  const text = err instanceof Error ? err.message : String(err), at = text.indexOf(ENGINE_SAID);
  return at < 0 ? S.talkNotOpened : saidWords(text.slice(at + ENGINE_SAID.length).trim());
};

export function WaveButton({ props: { session, talk } }: EntryProps<WaveProps>) {
  const api = usePluginApi();
  const begin = useTalk();
  const open = useOpen();
  const [state, setState] = useState<Record<string, unknown> | undefined>(undefined);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  /** A press on the microphone its host half hasn't taken: it was away. */
  const owed = useRef<{ talk: unknown; on: boolean } | undefined>(undefined);
  const microphone = useCallback((talk: unknown, on: boolean): void => {
    const mine = { talk, on };
    owed.current = mine;
    const settle = (): void => { if (owed.current === mine) owed.current = undefined; };
    void Promise.resolve(api.host.call("talkMicrophone", mine)).then(settle, () => undefined);
  }, [api]);
  useEffect(() => {
    let live = true, heard = false;
    const take = (s: unknown): void => {
      const now = s as Record<string, unknown> | null | undefined;
      const due = owed.current;
      if (due !== undefined && now?.talk !== undefined) {
        if (now.talk !== due.talk || now.phase === "over") owed.current = undefined;
        else if (now.unsure === true || (now.muted === true) === due.on) microphone(due.talk, due.on);
      }
      if (live) setState(now === null || now === undefined || now.gone === true ? undefined : now);
    };
    // Heard first, then asked: a change between the two isn't lost.
    const off = api.host.on("talk", (s) => { heard = true; take(s); });
    void Promise.resolve(api.host.call("talkNow", {})).then((s) => { if (!heard) take(s); }, () => undefined);
    return () => { live = false; off(); };
  }, [api, microphone]);

  // Whether there is somebody to talk through, asked before the press: the press itself opens the talk or Settings, whichever it is, and counts only a moment.
  const unset = useRef(false), offered = talk !== undefined;
  const ask = useCallback(() => {
    void Promise.resolve(api.host.call<{ ready?: unknown }>("talkReady", {})).then((r) => { unset.current = r?.ready === false; }, () => undefined);
  }, [api]);
  useEffect(() => {
    if (!offered) return;
    const off = [api.settings.watch(null, ask), api.points.watch("moss.voice.conversations", ask)];
    ask();
    return () => { for (const o of off) void Promise.resolve(o).then((f) => (typeof f === "function" ? f() : undefined), () => undefined); };
  }, [api, ask, offered]);
  const settings = useCallback((): void => void open({ kind: "settings", section: `${api.plugin.id}#settings`, item: "talk" }).catch(() => undefined), [api, open]);

  const has = offered, tell = useRef(talk?.tell);
  tell.current = talk?.tell;
  useEffect(() => {
    if (!has) return;
    const id = state?.talk;
    const call = (name: string, more: Record<string, unknown> = {}): void => void Promise.resolve(api.host.call(name, { talk: id, ...more })).catch(() => undefined);
    tell.current?.(state === undefined && refused === undefined ? undefined : {
      ...(state as TalkTold | undefined), ...(refused !== undefined ? { refused } : {}),
      onMicrophone: (on) => microphone(id, on), onHush: () => call("talkHush"),
      ...(state?.setUp === true ? { onSettings: settings } : {}),
      onAway: () => { if (refused !== undefined) setRefused(undefined); else call("talkAway"); },
    });
  }, [api, has, microphone, settings, state, refused]);
  useEffect(() => () => tell.current?.(undefined), []);

  const here = talk?.open !== undefined && talk.open.session === session;
  const press = useCallback(() => {
    if (talk === undefined || session === undefined || opening) return;
    setRefused(undefined);
    if (here) return talk.end();
    if (unset.current) { ask(); return settings(); }
    setOpening(true);
    void begin(session, talk.environment).then(() => setOpening(false), (err: unknown) => { setOpening(false); setRefused(said(err)); });
  }, [talk, session, here, opening, begin, ask, settings]);
  if (talk === undefined || session === undefined) return null;
  const name = here ? S.talkEnd : talk.open !== undefined ? S.talkMove : S.talkBegin;
  return (
    <button type="button" className="cl-voice-wave" data-on={here || undefined} aria-pressed={here} aria-busy={opening || undefined} aria-label={name} title={name} onPointerEnter={ask} onFocus={ask} onMouseDown={(e) => e.preventDefault()} onClick={press}>
      <MossIcon name="waveform" size={18} />
    </button>
  );
}
