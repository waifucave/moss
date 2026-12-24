// What Alpha's frames share about her: the bot's own record and what her main conversation has been doing (for "right now" and the day's tally).
import { useEffect, useState } from "react";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { seenFolder, type Seen } from "./seen";

export { NOW, type Seen } from "./seen";

export interface BotRef { id: string; name: string }
export interface BotNow { name: string; portrait?: string; model: string; state: string; mainSession: string; credit?: string; /** The user picked another avatar for her (the user layer's `avatar`). */ otherAvatar?: true }

export function useBot(ref: BotRef): BotNow | undefined {
  const api = usePluginApi();
  const [bot, setBot] = useState<BotNow | undefined>();
  useEffect(() => {
    let live = true;
    const take = (b: any) => { if (!live) return; const next: BotNow = { name: b.name, portrait: b.portrait, model: b.model, state: b.state, mainSession: b.mainSession, ...(typeof b.avatar?.credit === "string" && b.avatar.credit !== "" ? { credit: b.avatar.credit } : {}), ...(Array.isArray(b.userLayer) && b.userLayer.includes("avatar") ? { otherAvatar: true as const } : {}) }; setBot((was) => (was !== undefined && JSON.stringify(was) === JSON.stringify(next) ? was : next)); };
    void api.bots?.get(ref.id).then(take, () => undefined);
    const stop = api.bots?.watch((b: any) => { if (b.id === ref.id) take(b); });
    return () => { live = false; stop?.(); };
  }, [api, ref.id]);
  return bot;
}


/** What her main conversation has shown so far (the last tool, the replies, a card that waits), followed live. */
export function useSeen(session: string | undefined): Seen {
  const api = usePluginApi();
  const [seen, setSeen] = useState<Seen>({ tools: 0, replies: 0, waiting: false, files: 0, today: { replies: 0, tools: 0, files: 0 } });
  useEffect(() => {
    const { history, follow: followed } = api.conversation ?? {};
    if (!session || history === undefined || followed === undefined) return;
    let live = true;
    const fold = seenFolder();
    // The history is folded once, in order; each followed event after it costs one fold and draws only if it changed what she shows.
    // Followed from its last event, so nothing written between the two is missed (a turn's end lost left her at work).
    let stop: (() => void) | undefined;
    const follow = (since?: number) => { if (live) stop = followed(session, (e: Record<string, unknown>) => { if (fold.take(e) && live) setSeen(fold.seen()); }, ...(since === undefined ? [] : [{ since }])); };
    void history(session, { limit: 300 }).then((h: any) => {
      const events = (h.events as Record<string, unknown>[]).slice().sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
      for (const e of events) fold.take(e);
      if (live) setSeen(fold.seen());
      // (Numbers from 2^50 are what an environment set aside until it is copied back, no place in the log.)
      follow(events.reduce((last, e) => (typeof e.seq === "number" && e.seq < 2 ** 50 && e.seq > last ? e.seq : last), -1));
    }, () => follow());
    return () => { live = false; stop?.(); };
  }, [api, session]);
  return seen;
}

/** Dark when the tab's own surface token is: the window's appearance reaches a frame as tokens. */
export function useDark(): boolean {
  const read = () => {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--moss-color-surface").trim();
    const m = /^#([0-9a-f]{6})/i.exec(v);
    if (m === null) return window.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
    const n = parseInt(m[1]!, 16);
    return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255 < 0.5;
  };
  const [dark, setDark] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setDark((d) => { const n = read(); return n === d ? d : n; }), 1000);
    return () => clearInterval(t);
  }, []);
  return dark;
}
