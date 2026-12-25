// Keeping this environment awake for a session the person asked it for (`session.keepAwake`): the machine doesn't sleep for being idle
// while such a session is on it and not in the archive. Told at every change of a session, and looked at again now and then, as a session
// that is deleted says nothing.
import { sessionMotion, type SessionView } from "@waifucave/moss-protocol";
import type { PowerKeeper } from "./power";

const LOOK_MS = 60_000;

export interface AwakeSessions {
  list(): readonly SessionView[];
  watch(fn: (view: SessionView) => void): () => void;
  /** Whether the session runs on this environment. */
  keptHere(id: string): boolean;
}

export function keepAwakeForSessions(host: AwakeSessions, power: PowerKeeper, every: (fn: () => void, ms: number) => () => void = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t); }): () => void {
  const asked = new Set<string>();
  let letGo: (() => void) | undefined;
  const settle = (): void => {
    if (asked.size > 0) letGo ??= power.hold("a coding session you keep awake");
    else { letGo?.(); letGo = undefined; }
  };
  const look = (v: SessionView): void => {
    if (v.awake === true && v.archived !== true && host.keptHere(v.id)) asked.add(v.id);
    else if (!asked.delete(v.id)) return;
    settle();
  };
  const all = (): void => { asked.clear(); for (const v of host.list()) if (v.awake === true && v.archived !== true && host.keptHere(v.id)) asked.add(v.id); settle(); };
  all();
  const off = host.watch(look);
  const stop = every(() => { if (asked.size > 0) all(); }, LOOK_MS);
  return () => { off(); stop(); asked.clear(); settle(); };
}

/** A session's agent asks for it for as long as its work runs (`Workspace`, awake): its turn, what it left running and the sessions it started. It
 *  ends by itself with that work, with the session, and when that goes into the archive or to another environment; a restart ends it too. The
 *  person's own switch (above) is another hold, which this never touches. */
export function awakeWhileWorking(host: AwakeSessions, power: PowerKeeper): { hold(id: string): boolean; letGo(id: string): void; close(): void } {
  const held = new Map<string, () => void>();
  const letGo = (id: string): void => { held.get(id)?.(); held.delete(id); };
  const works = (v: SessionView): boolean => { const m = sessionMotion(v); return (m === "running" || m === "waiting" || (v.queued ?? 0) > 0) && v.archived !== true && host.keptHere(v.id); };
  const off = host.watch((v) => { if (held.has(v.id) && !works(v)) letGo(v.id); });
  return {
    hold(id) {
      const v = host.list().find((x) => x.id === id);
      if (v === undefined || !works(v)) return false;
      if (!held.has(id)) held.set(id, power.hold("a coding session at work"));
      return true;
    },
    letGo,
    close() { off(); for (const id of [...held.keys()]) letGo(id); },
  };
}
