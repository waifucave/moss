// A computer in use by a bot or a coding session, as the card in the chat and its page follow it (the engine's `screen.works`, `screen.work` and `screen_work_changed`).
// Without React and without a way to the engine of its own: each app gives a `WorkPort`, so both show the same.
import { useEffect, useRef, useState } from "react";
import { windowText } from "../window-text";

export interface Worker { bot?: string; session?: string }
/** `ScreenWork` of the protocol, as far as a window needs it. */
export interface Work extends Worker {
  computer: string;
  here?: true;
  on: "app" | "screen" | "browser";
  app?: string;
  doing?: string;
  picture?: number;
  pointer?: { x: number; y: number };
  tab?: string;
  taken?: { mine?: true; by?: string };
}
export interface WorkPicture { number: number; width: number; height: number; url: string }
export interface WorkPort {
  /** Everything at work now; nothing where the engine can't say (an older one, or none now). */
  works(): Promise<Work[]>;
  /** The newest picture, unless it is the one numbered `after`. */
  picture(who: Worker, computer: string, after: number): Promise<WorkPicture | undefined>;
  changed(fn: (e: Worker & { computer: string; now: Work | null }) => void): () => void;
  /** Take over, through this window's own watch of that screen, and give it back; false: it wasn't done. */
  take(who: Worker, computer: string, stream: string): Promise<boolean>;
  giveBack(who: Worker, computer: string): Promise<boolean>;
}

const same = (a: Worker, b: Worker): boolean => a.bot === b.bot && a.session === b.session;

/** What `who` does at a computer now. At work on two at once: the one shown stays until it is over, then the other is. */
export function useWork(port: WorkPort | undefined, who: Worker | undefined): Work | undefined {
  const [all, setAll] = useState<readonly Work[]>([]);
  const shown = useRef<string>(undefined);
  const { bot, session } = who ?? {};
  useEffect(() => {
    setAll([]);
    shown.current = undefined;
    if (port === undefined || (bot === undefined && session === undefined)) return;
    const me: Worker = { ...(bot === undefined ? {} : { bot }), ...(session === undefined ? {} : { session }) };
    let live = true, heard = 0;
    const off = port.changed((e) => {
      if (!same(e, me)) return;
      heard++;
      setAll((was) => { const rest = was.filter((w) => w.computer !== e.computer); return e.now === null ? rest : was.some((w) => w.computer === e.computer) ? was.map((w) => (w.computer === e.computer ? e.now! : w)) : [...was, e.now]; });
    });
    const read = (): void => { const before = heard; void port.works().then((list) => { if (live && heard === before) setAll(list.filter((w) => same(w, me))); }, () => undefined); };
    read();
    // (The connection to the engine may have been away: nothing says so to a window.)
    const again = setInterval(read, 20_000);
    return () => { live = false; off(); clearInterval(again); };
  }, [port, bot, session]);
  const now = all.find((w) => w.computer === shown.current) ?? all[0];
  shown.current = now?.computer;
  return now;
}

/** The newest picture of it, only while it is looked at. The one before stays until the next is there; another computer's never does. */
export function useWorkPicture(port: WorkPort | undefined, work: Work | undefined): WorkPicture | undefined {
  const [seen, setSeen] = useState<{ of: string; picture: WorkPicture }>();
  const of = work === undefined ? "" : JSON.stringify([work.bot, work.session, work.computer]), number = work?.picture ?? 0;
  const last = useRef(0);
  useEffect(() => { last.current = 0; setSeen(undefined); }, [of, port]);
  useEffect(() => {
    if (port === undefined || work === undefined || number === 0) return;
    let live = true;
    void port.picture({ ...(work.bot === undefined ? {} : { bot: work.bot }), ...(work.session === undefined ? {} : { session: work.session }) }, work.computer, last.current).then((p) => {
      if (!live || p === undefined || p.number <= last.current) return;
      last.current = p.number;
      setSeen({ of, picture: p });
    }, () => undefined);
    return () => { live = false; };
  }, [port, of, number]);
  return seen !== undefined && seen.of === of && work !== undefined ? seen.picture : undefined;
}

/** What the card's bar says. "Your computer" only on that computer itself. */
export function workWords(name: string, work: Work): string {
  const { computer, here, on } = work;
  // (The one kind of device that isn't a name; "iPad" and the like, and a device's own name, stay as they are.)
  const taken = work.taken?.by === "Android phone" ? { ...work.taken, by: windowText("moss.screen-view.work.android") } : work.taken;
  if (taken !== undefined) {
    if (on === "browser") return taken.mine ? windowText("moss.screen-view.work.youBrowser") : taken.by === undefined ? windowText("moss.screen-view.work.otherBrowser") : windowText("moss.screen-view.work.byBrowser", { device: taken.by });
    if (here) return taken.mine ? windowText("moss.screen-view.work.youHere") : taken.by === undefined ? windowText("moss.screen-view.work.otherHere") : windowText("moss.screen-view.work.byHere", { device: taken.by });
    return taken.mine ? windowText("moss.screen-view.work.you", { computer }) : taken.by === undefined ? windowText("moss.screen-view.work.other", { computer }) : windowText("moss.screen-view.work.by", { device: taken.by, computer });
  }
  return on === "browser" ? windowText("moss.screen-view.work.browser", { name }) : here ? windowText("moss.screen-view.work.here", { name }) : windowText("moss.screen-view.work.using", { name, computer });
}

/** Under the picture: what it does, as it said it, else what it uses. */
export function doingWords(name: string, work: Work): string {
  if (work.taken !== undefined) return work.taken.mine ? windowText("moss.screen-view.work.waits", { name }) : workWords(name, work);
  return work.doing ?? (work.on === "browser" || work.app === undefined ? workWords(name, work) : windowText("moss.screen-view.work.app", { app: work.app }));
}
