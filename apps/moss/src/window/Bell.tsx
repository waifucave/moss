import { windowText } from "./window-text";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MossIcon, noticeText, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { cardWord } from "../../../../packages/app-release/src/card-language";
import { bridge, shortTime } from "./bridge";
import { CardFrame } from "./cards/CardFrame";
import { Face } from "./faces/Face";
import { ReviewFolder } from "./list/Notices";
import { NOTICE_WORDS, type BotRow, type CardRow, type MossView } from "../shared/view";

/** The bell at a conversation's top right: a dot when something waits. Its list has a line for each thing that waits for the person and for
 *  each thing the engine has to say; a press opens the line in place, one at a time. */
export function Bell({ notices, cards, bots }: { notices?: MossView["notices"]; cards: readonly CardRow[]; bots: readonly BotRow[] }) {
  const [open, setOpen] = useState(false);
  const [line, setLine] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const count = cards.length + (notices?.unseen ?? 0), items = [...(notices?.items ?? [])].sort((a, b) => Number(b.warning !== undefined) - Number(a.warning !== undefined));
  useEffect(() => { if (open && (notices?.unseen ?? 0) > 0) void bridge().noticesSeen(); }, [open, notices?.unseen]);
  useEffect(() => { if (!open) setLine(undefined); }, [open]);
  useEffect(() => {
    if (!open) return;
    // Escape closes this alone: it doesn't also stop the bot's turn.
    const away = (e: Event): void => {
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : box.current?.contains(e.target as Node)) return;
      if (e instanceof KeyboardEvent) {
        e.preventDefault(); e.stopPropagation();
        box.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus({ preventScroll: true });
      }
      setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", away, true);
    return () => { window.removeEventListener("pointerdown", away); window.removeEventListener("keydown", away, true); };
  }, [open]);
  const row = (id: string, whose: string, title: string, sign: ReactNode, more: () => ReactNode, tint?: "orange" | "red") => {
    const isOpen = line === id;
    return (
      <li key={id} className="notification" data-open={isOpen || undefined} data-tint={tint}>
        <button type="button" className="notification__line" aria-expanded={isOpen} aria-label={`${whose}: ${title}`} onClick={() => setLine(isOpen ? undefined : id)}>
          <span className="notification__sign" aria-hidden="true">{sign}</span>
          <span className="notification__title">{title}</span>
          <MossIcon name="chevron-down" size={16} />
        </button>
        {isOpen ? <div className="notification__more"><div>{more()}</div></div> : null}
      </li>
    );
  };
  return (
    <div className="bell" ref={box}>
      <button type="button" className="round-button" aria-label={count > 0 ? windowText("moss.bots.named.notifications", { count }) : windowText("moss.bots.notifications")} title={windowText("moss.bots.notifications")} aria-controls={open ? "bot-notifications" : undefined} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="bell__sign" data-new={count > 0 || undefined}><MossIcon name="bell" size={22} /></span>
      </button>
      {open ? (
        <section id="bot-notifications" className="bell__list" aria-label={windowText("moss.bots.notifications")}>
          <h2>{windowText("moss.bots.notifications")}</h2>
          {cards.length + items.length === 0 ? <p>{windowText("moss.bots.whenABotNeedsYourAnswerIt")}</p> : <ul>
            {cards.map((c) => {
              const bot = bots.find((b) => b.id === c.bot), name = bot?.name ?? "MOSS";
              return row(`card-${c.id}`, name, c.title !== undefined ? cardWord(c.title, windowLanguage()) : windowText("moss.bots.dynamic.needsYou", { name }),
                bot !== undefined ? <Face name={bot.name} {...(bot.face !== undefined ? { face: bot.face } : {})} mood="idle" size={28} surface="page" /> : <MossIcon name="hand" size={18} />,
                () => <CardFrame bare card={c} />);
            })}
            {items.map((n) => row(`notice-${n.id}`, "MOSS", noticeText(n.warning, n.text), <MossIcon name={n.warning === undefined ? "info" : "alert"} size={18} />, () => <>
              {n.said !== undefined ? <p className="notification__said">{noticeText(n.warning, n.said)}</p> : null}
              <p>{[n.where, n.count > 1 ? NOTICE_WORDS.repeats.replace("{}", String(n.count)) : undefined, n.more !== undefined ? NOTICE_WORDS.more.replace("{}", String(n.more)) : undefined, shortTime(n.at)].filter(Boolean).join(" · ")}</p>
              {n.reviewFolder && <ReviewFolder id={n.id} className="notification__dismiss" />}
              <button type="button" className="notification__dismiss" onClick={() => void bridge().noticesDismiss(n.id)}>{NOTICE_WORDS.dismiss}</button>
            </>, n.warning === undefined ? undefined : n.warning === "model_ended" ? "red" : "orange"))}
          </ul>}
        </section>
      ) : null}
    </div>
  );
}
