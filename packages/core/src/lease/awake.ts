// Keeping this environment awake for a session the person asked it for (`session.keepAwake`): the machine doesn't sleep for being idle
// while such a session is on it and not in the archive. Told at every change of a session, and looked at again now and then, as a session
// that is deleted says nothing.
import type { SessionView } from "@waifucave/moss-protocol";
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
