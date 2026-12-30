// The talk that is open, for the box: that there is one, with whom and since when the engine says (`talk.list`, `talks_changed`), to every window; what it is at,
// the voice plugin's button hands over (`tell`). A press on End is the engine's to carry out, whatever that plugin does.
import type { OpenTalk } from "@waifucave/moss-plugin-sdk";
import type { CoreClient } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComposerTalkNow } from "./types";

/** What the voice plugin's button says (its `TalkTold`). */
export interface TalkTold extends Partial<Pick<ComposerTalkNow, "phase" | "words" | "muted" | "why" | "costUsd" | "unpriced" | "onMicrophone" | "onHush" | "onSettings" | "onAway">> {
  talk?: string;
  session?: string;
  refused?: string;
}

export interface TalkHere {
  /** What the voice plugin's button is given; undefined: no button. */
  wave?: { open?: OpenTalk; environment?: string; end: () => void; tell: (told: TalkTold | undefined) => void };
  now?: ComposerTalkNow;
}

/** The line over the box, of what the engine and the voice plugin say. */
export function talkLine(o: { session: string; open?: OpenTalk; /** Why one ended by itself, as the engine says. */ ended?: { id: string; why: string; onAway: () => void }; told?: TalkTold; name?: string; movedFrom?: string; onEnd: () => void; onGo?: () => void }): ComposerTalkNow | undefined {
  const { open, told } = o;
  const away = told?.onAway !== undefined ? { onAway: told.onAway } : {};
  if (open === undefined) {
    if (told?.refused !== undefined) return { since: 0, phase: "over", why: told.refused, ...away };
    if (o.ended !== undefined) return { since: 0, phase: "over", why: o.ended.why, ...(told?.talk === o.ended.id && told.costUsd !== undefined ? { costUsd: told.costUsd } : {}), onAway: o.ended.onAway };
    if (told?.phase !== "over" || told.session !== o.session || (told.why === undefined && told.costUsd === undefined && told.unpriced !== true)) return undefined;
    return { since: 0, phase: "over", ...(told.why !== undefined ? { why: told.why } : {}), ...(told.costUsd !== undefined ? { costUsd: told.costUsd } : {}), ...(told.unpriced === true ? { unpriced: true } : {}), ...(told.onSettings !== undefined ? { onSettings: told.onSettings } : {}), ...away };
  }
  // What is told of another talk, or of this one's end, isn't this one now.
  const mine = told?.talk === open.id && told.phase !== "over" ? told : undefined;
  const line: ComposerTalkNow = {
    since: open.since, onEnd: o.onEnd, ...(mine?.phase !== undefined ? { phase: mine.phase } : {}), ...(mine?.muted === true ? { muted: true } : {}),
    ...(mine?.onMicrophone !== undefined ? { onMicrophone: mine.onMicrophone } : {}),
  };
  if (open.session !== o.session) return { ...line, with: { ...(o.name !== undefined ? { name: o.name } : {}), ...(o.onGo !== undefined ? { onGo: o.onGo } : {}) }, ...(told?.refused !== undefined ? { why: told.refused } : {}) };
  return {
    ...line, ...(mine?.words !== undefined ? { words: mine.words } : {}), ...(mine?.why !== undefined ? { why: mine.why } : {}), ...(mine?.onHush !== undefined ? { onHush: mine.onHush } : {}),
    ...(o.movedFrom !== undefined ? { movedFrom: o.movedFrom } : {}),
  };
}

export function useTalkHere(o: { core: CoreClient | undefined; session: string; environment?: string; can: boolean; titleOf: (session: string) => Promise<string | undefined>; onOpenSession?: (session: string) => void }): TalkHere {
  const { core, session, can, titleOf, onOpenSession } = o;
  const [engine, setEngine] = useState<{ open?: OpenTalk; on: boolean }>({ on: false });
  const [told, setTold] = useState<TalkTold | undefined>(undefined);
  const [ended, setEnded] = useState<{ id: string; why: string } | undefined>(undefined);
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  /** The talk that a press moved here, and the session it was with. */
  const [moved, setMoved] = useState<{ talk: string; from: string } | undefined>(undefined);
  const last = useRef<OpenTalk | undefined>(undefined);
  useEffect(() => {
    if (core === undefined) return;
    let live = true, heard = false;
    const take = (e: { talks?: unknown; on?: unknown; ended?: unknown }): void => {
      if (!live) return;
      const why = e.ended as { id: string; why: string } | undefined;
      if (why !== undefined || (Array.isArray(e.talks) && e.talks.length > 0)) setEnded(why);
      const open = (Array.isArray(e.talks) ? (e.talks as OpenTalk[]) : []).at(-1);
      if (open !== undefined && last.current !== undefined && last.current.id !== open.id && last.current.session !== open.session) setMoved({ talk: open.id, from: last.current.session });
      last.current = open;
      setEngine({ ...(open !== undefined ? { open } : {}), on: e.on === true });
    };
    const off = core.on("talks_changed", (e) => { heard = true; take(e); });
    core.call("talk.list", {}).then((r) => { if (!heard) take(r ?? {}); }, () => undefined);
    return () => { live = false; off(); };
  }, [core]);
  const { open, on } = engine;
  const from = moved !== undefined && moved.talk === open?.id && open.session === session ? moved.from : undefined;
  const wanted = open !== undefined && open.session !== session ? open.session : from;
  useEffect(() => {
    if (wanted === undefined || names[wanted] !== undefined) return;
    let live = true;
    titleOf(wanted).then((title) => { if (live && title !== undefined && title !== "") setNames((n) => ({ ...n, [wanted]: title })); }, () => undefined);
    return () => { live = false; };
  }, [wanted, names, titleOf]);
  const end = useCallback(() => { if (open !== undefined) void core?.call("talk.end", { id: open.id }).catch(() => undefined); }, [core, open]);
  const now = talkLine({
    session, onEnd: end, ...(open !== undefined ? { open } : {}), ...(ended !== undefined ? { ended: { ...ended, onAway: () => setEnded(undefined) } } : {}), ...(told !== undefined ? { told } : {}),
    ...(open !== undefined && names[open.session] !== undefined ? { name: names[open.session]! } : {}), ...(from !== undefined && names[from] !== undefined ? { movedFrom: names[from]! } : {}),
    ...(open !== undefined && onOpenSession !== undefined ? { onGo: () => onOpenSession(open.session) } : {}),
  });
  return {
    ...(can && (on || open !== undefined) ? { wave: { ...(open !== undefined ? { open } : {}), ...(o.environment !== undefined ? { environment: o.environment } : {}), end, tell: setTold } } : {}),
    ...(now !== undefined ? { now } : {}),
  };
}
