import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The bell while an approval card waits, or while something dims the window. At all other times the app itself draws it, over this window's frame; a
// waiting card's buttons count only while nothing stands over that frame, and nothing in this window dims what stands over it, so then the shell draws
// it here instead, at the same place: nothing in the window moves, and what dims the window lies over the bell as over everything else. Its list
// holds the sessions that wait for the person. It opens over the sidebar, where no card is ever drawn; with the sidebar hidden a press goes
// straight to the one that has waited longest. The engine's notices are the app's own to show and come back with its bell.
import { useEffect, useRef, useState } from "react";
import type { WaitingSession } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { IconBell } from "./icons";
import { S } from "./strings";

/** How long it has waited; a routine's run says since when, as nobody was there. */
export function waitedWords(w: WaitingSession, now: number = Date.now()): string {
  const then = new Date(w.since);
  const today = then.toDateString() === new Date(now).toDateString();
  const hour = { hour: "numeric", minute: "2-digit" } as const;
  if (w.routine) return S.since(today ? then.toLocaleTimeString(windowLanguage(), hour) : then.toLocaleString(windowLanguage(), { month: "short", day: "numeric", ...hour }));
  const minutes = Math.floor((now - w.since) / 60_000);
  if (minutes < 1) return S.now;
  if (minutes < 60) return `${minutes}m`;
  return today ? then.toLocaleTimeString(windowLanguage(), hour) : then.toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
}

/** Where a press on a row leads: its session, or, for a card about what the person started (a plugin, a device), Settings, which asks it. */
export function waitingPlace(open: string, cards: readonly { id: string; kind: string; subject?: string }[]): { route: string; params: Record<string, string> } {
  if (!open.startsWith("card:")) return { route: "agent", params: { session: open } };
  const id = open.slice("card:".length), card = cards.find((c) => c.id === id);
  const section = card?.kind === "plugin-ok" || card?.subject?.startsWith("plugin-") === true ? "plugins" : card?.subject?.startsWith("device-") === true ? "devices" : undefined;
  return { route: "settings", params: { ...(section === undefined ? {} : { section }), card: id } };
}

export function Bell({ waiting, notices, fresh = false, overSidebar, shown, onGo }: {
  waiting: readonly WaitingSession[];
  /** The engine has notices, which wait with their bell. */
  notices: boolean;
  /** One of them hasn't been seen: the dot. */
  fresh?: boolean;
  /** The sidebar is there for the list to open over. */
  overSidebar: boolean;
  /** The session in front, whose card is in view already. */
  shown?: string;
  onGo: (session: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const listed = open && overSidebar;
  useEffect(() => {
    if (!listed) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // A press on a card's button goes to a frame of its own, which tells this document only that the focus left.
    const left = () => { if (document.activeElement?.tagName === "IFRAME") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("blur", left);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("blur", left); };
  }, [listed]);
  // Nothing left to list (answered elsewhere, its session gone): it is closed, or the next request would bring the list up by itself.
  const empty = waiting.length === 0 && !notices;
  useEffect(() => { if (empty) setOpen(false); }, [empty]);
  if (empty) return null;
  const press = () => {
    if (overSidebar) { setOpen(!open); return; }
    const next = waiting.find((w) => w.open !== shown);
    if (next !== undefined) onGo(next.open);
    else document.querySelector("iframe[data-moss-sealed]")?.scrollIntoView({ block: "center" });
  };
  const label = waiting.length > 0 ? S.bellWaiting(waiting.length) : S.bell;
  return (
    <div ref={box} className="cl-bell" onKeyDown={(e) => { if (e.key === "Escape" && listed) { e.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <button ref={button} type="button" className="cl-bell__button" aria-label={label} title={label} {...(overSidebar ? { "aria-expanded": listed } : {})} data-new={fresh || waiting.length > 0 || undefined} data-waits={waiting.length > 0 || undefined} onClick={press}>
        <IconBell />
      </button>
      {listed && (
        <section className="cl-bell__panel" aria-label={waiting.length > 0 ? S.needsYou : S.bell}>
          {waiting.length > 0 && <h2 className="cl-bell__title">{S.needsYou}</h2>}
          {waiting.length > 0 && (
            <ul className="cl-bell__list">
              {waiting.map((w) => (
                <li key={w.id}>
                  <button type="button" className="cl-bell__row" data-waiting-open={w.open} onClick={() => { setOpen(false); onGo(w.open); }}>
                    <span className="cl-bell__name">{w.title || S.untitled}</span>
                    <span className="cl-bell__meta">{[w.side ? S.inSideChat : "", waitedWords(w)].filter(Boolean).join(" · ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {notices && <p className="cl-bell__meta cl-bell__later">{S.noticesLater}</p>}
        </section>
      )}
    </div>
  );
}
