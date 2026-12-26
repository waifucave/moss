// The short labels of a session's work (`session.labels`), for a line that would show a cut-off command or prompt. What is there already is
// asked for at once; a new one only for a line that has stood for a moment in a window in sight, as a step that is about to be counted with
// others needs none. Until it is there, and where there is none, the line keeps its plain text.
import { useEffect, useRef, useState } from "react";
import type { CoreClient } from "./index";

/** Words up to this long stand in a line as they are. */
const SHORT_CHARS = 40;
export const tooLong = (words: string): boolean => words.length > SHORT_CHARS || words.includes("\n");

/** How long a line stands before a label is made for it. */
export const LABEL_AFTER = { ms: 4_000 };
/** When a label being made is asked for again. */
export const LABEL_AGAIN = { ms: [1_500, 2_500, 5_000, 10_000, 20_000] as readonly number[] };
const AT_ONCE = 100;
const NONE: ReadonlyMap<string, string> = new Map();

interface Asked { session: string; since: Map<string, number>; made: Set<string>; live: boolean }

/** The labels of the lines named in `of` (`call:<id>`, `task:<id>`), by those names. */
export function useWorkLabels(core: CoreClient | undefined, session: string | undefined, of: readonly string[]): ReadonlyMap<string, string> {
  const [labels, setLabels] = useState<{ session?: string; map: ReadonlyMap<string, string> }>({ map: NONE });
  const asked = useRef<Asked | undefined>(undefined);
  const known = useRef(labels);
  known.current = labels;
  const names = of.join("\n");
  useEffect(() => () => { if (asked.current !== undefined) asked.current.live = false; asked.current = undefined; }, [core, session]);
  useEffect(() => {
    if (core === undefined || session === undefined || names === "") return;
    const mine = (asked.current ??= { session, since: new Map(), made: new Set(), live: true });
    const all = names.split("\n"), now = performance.now();
    const ask = async (which: string[], make: boolean): Promise<string[]> => {
      const r = await core.call("session.labels", { id: session, of: which, ...(make ? { make: true } : {}) }) as { labels: { of: string; label: string }[]; making: string[] };
      if (mine.live && r.labels.length > 0) setLabels((was) => ({ session, map: new Map([...(was.session === session ? was.map : NONE), ...r.labels.map((l) => [l.of, l.label] as const)]) }));
      return r.making;
    };
    for (const name of [...mine.since.keys()]) if (!all.includes(name)) mine.since.delete(name);
    const fresh = all.filter((n) => !mine.since.has(n));
    for (const n of fresh) mine.since.set(n, now);
    for (let i = 0; i < fresh.length; i += AT_ONCE) void ask(fresh.slice(i, i + AT_ONCE), false).catch(() => undefined);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = (): void => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      const open = all.filter((n) => !mine.made.has(n) && !(known.current.session === session && known.current.map.has(n)));
      const due = open.filter((n) => performance.now() - mine.since.get(n)! >= LABEL_AFTER.ms).slice(-AT_ONCE);
      for (const n of due) mine.made.add(n);
      if (due.length > 0) void (async () => {
        let making = await ask(due, true);
        for (const ms of LABEL_AGAIN.ms) {
          if (making.length === 0 || !mine.live) return;
          await new Promise((ok) => setTimeout(ok, ms));
          if (mine.live) making = await ask(making, false);
        }
      })().catch(() => undefined);
      const next = open.filter((n) => !mine.made.has(n)).map((n) => mine.since.get(n)! + LABEL_AFTER.ms);
      if (next.length > 0) timer = setTimeout(go, Math.max(0, Math.min(...next) - performance.now()));
    };
    go();
    document.addEventListener("visibilitychange", go);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", go); };
  }, [core, session, names]);
  return labels.session === session ? labels.map : NONE;
}
