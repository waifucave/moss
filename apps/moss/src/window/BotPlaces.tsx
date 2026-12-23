// A bot's three pages and the row that switches them, as on the iPhone and the iPad: its chat, its routines and its files.
import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { bridge, shortTime } from "./bridge";
import { BotHome, Routines } from "./panel/SidePanel";
import { NOTICE_WORDS, type Attachment, type BotRow, type MossView } from "../shared/view";

export type Place = "chat" | "routines" | "files";
const PLACES: { id: Place; name: string; icon: "chat" | "calendar" | "folder" }[] = [
  { id: "chat", name: "Chat", icon: "chat" }, { id: "routines", name: "Routines", icon: "calendar" }, { id: "files", name: "Files", icon: "folder" },
];

export function PlaceRow({ place, onPlace }: { place: Place; onPlace: (to: Place) => void }) {
  return (
    <nav className="places" aria-label="Pages" style={{ "--at": PLACES.findIndex((p) => p.id === place) } as React.CSSProperties}>
      <span className="places__mark" aria-hidden="true" />
      {PLACES.map((p) => (
        <button key={p.id} type="button" aria-label={p.name} title={p.name} aria-current={p.id === place ? "page" : undefined} onClick={() => onPlace(p.id)}>
          <MossIcon name={p.icon} size={22} {...(p.id === place ? { selected: true } : {})} />
        </button>
      ))}
    </nav>
  );
}

export function BotPlace({ bot, place, corner, files, cardsKey }: { bot: BotRow; place: Exclude<Place, "chat">; corner?: React.ReactNode; /** What the bot sent in its replies. */ files: readonly Attachment[]; cardsKey?: string }) {
  return (
    <main className="place" aria-label={`${bot.name}'s ${place}`}>
      <h1 className="place__title">{place === "routines" ? "Routines" : "Files"}</h1>
      <div className="place__corner">{corner}</div>
      <div className="place__body">
        {place === "routines" ? <Routines front bot={bot} {...(cardsKey !== undefined ? { cardsKey } : {})} /> : <section className="panel-files"><BotHome bot={bot.id} />{files.length > 0 ? <><h3>From replies</h3>{files.map((f) => (
          <button key={`${f.seq}-${f.n}`} type="button" onClick={() => { if (f.seq !== undefined && f.n !== undefined) void bridge().openReplyFile?.(bot.id, f.seq, f.n, "open"); }}><MossIcon name="file" size={17} /><bdi>{f.name}</bdi></button>))}</> : null}</section>}
      </div>
    </main>
  );
}

/** The bell at a conversation's top right: how much waits, and what the engine has to say. */
export function Bell({ notices, waiting }: { notices?: MossView["notices"]; waiting: number }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const count = waiting + (notices?.unseen ?? 0);
  useEffect(() => { if (open && (notices?.unseen ?? 0) > 0) void bridge().noticesSeen(); }, [open, notices?.unseen]);
  useEffect(() => {
    if (!open) return;
    // Escape closes this alone: it doesn't also stop the bot's turn.
    const away = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : box.current?.contains(e.target as Node)) return;
      if (e instanceof KeyboardEvent) { e.preventDefault(); e.stopPropagation(); }
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", away, true);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", away, true); };
  }, [open]);
  return (
    <div className="bell" ref={box}>
      <button type="button" className="round-button" aria-label={count > 0 ? `${count} need you` : "Notices"} title="Notices" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <MossIcon name="bell" size={22} />
        {count > 0 ? <span className="bell__count" aria-hidden="true">{count > 50 ? "+" : count}</span> : null}
      </button>
      {open ? (
        <section className="bell__list" aria-label={NOTICE_WORDS.title}>
          <h2>{NOTICE_WORDS.title}</h2>
          {notices === undefined || notices.items.length === 0 ? <p>Nothing new.</p>
            : <ul>{notices.items.map((n) => <li key={n.id}><p>{n.text}</p><small>{[n.where, shortTime(n.at)].filter(Boolean).join(" · ")}</small></li>)}</ul>}
        </section>
      ) : null}
    </div>
  );
}
