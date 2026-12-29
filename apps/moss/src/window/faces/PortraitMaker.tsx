// The portraits of bots that have a character and no picture of it yet: given one by a tool or on another environment, or before portraits
// were kept. Each is drawn out of sight in a document of its own (main/figures.ts `still`), one at a time, while MOSS is open; the engine
// keeps it, and the bot's row then shows it. The bot whose chat is open makes its own there.
import { useEffect, useRef, useState } from "react";
import type { BotRow } from "../../shared/view";
import { bridge } from "../bridge";

/** The window comes first. */
export const PORTRAITS_AFTER_MS = 5_000;
/** One that isn't there by then can't be drawn now; it is tried again later. */
const LONGEST_MS = 75_000;
const AGAIN_MS = 10 * 60_000;

export function PortraitMaker({ bots, open, rev, after = PORTRAITS_AFTER_MS }: { bots: readonly BotRow[]; /** The bot whose chat shows. */ open?: string; /** Counts the changes of settings. */ rev: number; after?: number }) {
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState<{ bot: string; src: string }>();
  const [looked, setLooked] = useState(0);
  // Bots with no character as of `rev`, and those whose character couldn't be drawn, until when.
  const none = useRef<{ rev: number; bots: Set<string> }>({ rev, bots: new Set() });
  const failed = useRef(new Map<string, number>());
  useEffect(() => { const t = setTimeout(() => setReady(true), after); return () => clearTimeout(t); }, [after]);
  if (none.current.rev !== rev) none.current = { rev, bots: new Set() };
  const wants = (id: string) => id !== open && !none.current.bots.has(id) && (failed.current.get(id) ?? 0) < Date.now();
  const next = !ready || now !== undefined ? undefined : bots.find((b) => b.portrait === undefined && wants(b.id))?.id;
  useEffect(() => {
    if (next === undefined) return;
    let live = true;
    const at = none.current;
    void Promise.resolve(bridge().figureOpen?.(next, undefined, true)).catch(() => undefined).then((got) => {
      if (!live) { if (got !== undefined) bridge().figureClose?.(got.src); return; }
      if (got === undefined) { at.bots.add(next); setLooked((n) => n + 1); } else setNow({ bot: next, src: got.src });
    });
    return () => { live = false; };
  }, [next, looked, rev]);
  // Done once the bot has it (or is gone, or its chat was opened), and given up after a while.
  const done = now !== undefined && (now.bot === open || bots.find((b) => b.id === now.bot)?.portrait !== undefined || !bots.some((b) => b.id === now.bot));
  useEffect(() => {
    if (now === undefined) return;
    if (done) { bridge().figureClose?.(now.src); setNow(undefined); return; }
    const t = setTimeout(() => { failed.current.set(now.bot, Date.now() + AGAIN_MS); bridge().figureClose?.(now.src); setNow(undefined); }, LONGEST_MS);
    return () => clearTimeout(t);
  }, [now, done]);
  return now === undefined ? null : <iframe key={now.src} className="portrait-maker" src={now.src} title="" aria-hidden="true" tabIndex={-1} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" />;
}
