import { windowText } from "../window-text";
// The left strip (spec §6.10), the iPhone's (HostRail.swift): only the bots' faces, a plus for a new one above them, the search and
// the person's round button under them. The chosen bot is marked by a bar in its colour at the window's edge. A face says its name
// and what the bot is doing in a small card while the pointer rests on it or the keyboard stands on it (BotTip.tsx); a secondary
// click opens its menu; the search is a sheet over the window (Finder.tsx); the person's button opens where the bots run,
// the notices, the Plugins page and Settings (Person.tsx). Every word a bot wrote is drawn as text, never as markup.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { bridge } from "../bridge";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { BotTip } from "./BotTip";
import { Finder } from "./Finder";
import { NewBot } from "./NewBot";
import { Person } from "./Person";
import { Rows } from "./Rows";
import { needsYou } from "../../shared/needs-you";
import type { BotRow, MossView } from "../../shared/view";

export type Page = { bot: string } | { page: "plugins" | "settings" };

/** How long the pointer rests on a face before its card opens; from one face to the next it follows at once. */
export const REST_MS = 350;

export { needsYou };

export function BotList(props: { view: MossView; page: Page; onPage: (p: Page) => void; /** A message the search found: its bot is opened, at it. */ onFound?: (bot: string, message: string) => void; /** How a bot looks and what it is called, from its menu. */ onCustomize?: (bot: string) => void; /** A bot's own settings (its panel), from its menu. */ onBotSettings?: (bot: string) => void; /** A card of the strip a key asked for, and how often one was: again closes it. */ asked?: { what: "new" | "find"; n: number }; /** Counts the asks for a new bot from outside the window (the menu on MOSS's icon). */ newAsked?: number }) {
  const { view } = props, bots = view.bots;
  /** A bot's menu: a secondary click on its face, or Shift+F10 / the menu key on it. Its look comes first, then its settings. */
  const [menu, setMenu] = useState<{ bot: string; x: number; y: number } | undefined>(undefined);
  const [open, setOpen] = useState<"new" | "find" | undefined>(undefined);
  const askedFor = props.asked;
  useEffect(() => { if (askedFor !== undefined) setOpen((o) => (o === askedFor.what ? undefined : askedFor.what)); }, [askedFor]);
  const [failure, setFailure] = useState<string>();
  const newest = useRef(0);
  const order = async (send: () => void | Promise<string | undefined>) => {
    const mine = ++newest.current;
    setFailure(undefined);
    try {
      const why = await send();
      if (mine === newest.current && why) setFailure(why);
    } catch { if (mine === newest.current) setFailure(windowText("moss.bots.engine.orderFailed")); }
  };
  const plus = useRef<HTMLButtonElement>(null), glass = useRef<HTMLButtonElement>(null);
  const [tip, setTip] = useState<{ bot: string; y: number; by: "pointer" | "keyboard" } | undefined>(undefined);
  const tipId = useId(), rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** When a card last closed: the next face's follows at once. */
  const closed = useRef(-REST_MS);
  const waiting = useMemo(() => needsYou(view), [view.bots, view.cards, view.secretPrompts]);
  const selected = "bot" in props.page ? props.page.bot : undefined;
  useEffect(() => { if ((props.newAsked ?? 0) > 0) { setMenu(undefined); setOpen("new"); } }, [props.newAsked]);
  const hush = (): void => { clearTimeout(rest.current); setTip(undefined); };
  useEffect(() => () => clearTimeout(rest.current), []);
  const look = (bot: string, by: "pointer" | "keyboard", y: number): void => {
    clearTimeout(rest.current);
    const show = (): void => setTip({ bot, y, by });
    if (by === "keyboard" || performance.now() - closed.current < REST_MS) show();
    else rest.current = setTimeout(show, REST_MS);
  };
  const leave = (by: "pointer" | "keyboard"): void => {
    clearTimeout(rest.current);
    if (tip?.by === by) { closed.current = performance.now(); setTip(undefined); }
  };
  const row = (id: string): HTMLElement | null => document.querySelector(`[data-bot-row="${CSS.escape(id)}"]`);
  const go = (bot: string): void => { setOpen(undefined); hush(); props.onPage({ bot }); };
  const shownTip = tip === undefined || menu !== undefined || open !== undefined ? undefined : bots.find((b) => b.id === tip.bot);
  const empty = view.pieces.bots === "waiting" ? windowText("moss.bots.dynamic.waiting") : view.botsLoading === true ? windowText("moss.bots.dynamic.loading") : windowText("moss.bots.dynamic.noBots");
  return (
    <nav className="list" data-col="list" aria-label={windowText("moss.bots.bots")}>
      <div className="list__top">
        <button type="button" ref={plus} className="rail-button" aria-label={windowText("moss.bots.newBot")} title={windowText("moss.bots.newBot")} aria-haspopup="dialog" aria-expanded={open === "new"} onClick={() => setOpen((o) => (o === "new" ? undefined : "new"))}>
          <MossIcon name="plus" size={22} /><kbd className="key-hint" aria-hidden="true">N</kbd>
        </button>
        {open === "new" ? <NewBot opener={() => plus.current} defaultModel={view.setup?.default?.model} onMade={go} onClose={() => setOpen(undefined)} /> : null}
      </div>
      {failure && <div role="alert" className="bot-tip" style={{ bottom: 12 }}>{failure}</div>}
      <Rows onPlace={(id, to) => void order(() => bridge().placeBot(id, to))}
        bots={bots} selected={selected} waiting={waiting} more={bots.length > 0 && view.botsLoading === true} {...(shownTip !== undefined ? { tip: { id: tipId, bot: shownTip.id } } : {})}
        onOpen={go} onMenu={(bot, x, y) => { hush(); setMenu({ bot, x, y }); }} onLook={look} onLeave={leave}
      />
      {/* In words for a screen reader; the middle of the window says the same to the eye while there is no bot at all. */}
      {bots.length === 0 ? <p className="visually-hidden list__empty" role="status">{empty}</p>
        : view.botsLoading === true ? <p className="visually-hidden list__empty" role="status" data-bots-loading>{windowText("moss.bots.loadingYourOtherBots")}</p> : null}
      <div className="list__bottom">
        <button type="button" ref={glass} className="rail-button" aria-label={windowText("moss.bots.searchBots")} title={windowText("moss.bots.search")} aria-haspopup="dialog" aria-expanded={open === "find"} data-find-open onClick={() => setOpen((o) => (o === "find" ? undefined : "find"))}>
          <MossIcon name="search" size={22} /><kbd className="key-hint" aria-hidden="true">K</kbd>
        </button>
        {open === "find" ? <Finder bots={bots} empty={empty} opener={() => glass.current} onOpen={(bot, message) => { go(bot); if (message !== undefined) props.onFound?.(bot, message); }} onClose={() => setOpen(undefined)} /> : null}
        <Person view={view} {...("page" in props.page ? { page: props.page.page } : {})} onPage={(page) => props.onPage({ page })} />
      </div>
      {shownTip !== undefined ? <BotTip id={tipId} bot={shownTip} waiting={waiting.has(shownTip.id)} {...(view.botsRun !== undefined ? { botsRun: view.botsRun } : {})} y={tip!.y} /> : null}
      {menu !== undefined ? (
        <BotMenu
          bot={bots.find((b) => b.id === menu.bot)} x={menu.x} y={menu.y}
          onClose={() => { const id = menu.bot; setMenu(undefined); row(id)?.focus(); }}
          onCustomize={() => { const id = menu.bot; setMenu(undefined); props.onCustomize?.(id); }}
          onSettings={() => { const id = menu.bot; setMenu(undefined); props.onBotSettings?.(id); }}
          onOpen={() => { const id = menu.bot; setMenu(undefined); go(id); }}
          onPin={(pinned) => { const id = menu.bot; setMenu(undefined); void order(() => bridge().pinBot(id, pinned)); }}
        />
      ) : null}
    </nav>
  );
}

/** A bot's small menu: its look first, then its settings and its conversation. The arrow keys move between the items; Escape or a press outside closes it. */
function BotMenu(props: { bot: BotRow | undefined; x: number; y: number; onClose: () => void; onCustomize: () => void; onSettings: () => void; onOpen: () => void; onPin: (pinned: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(props.y);
  // Whole in the window, for a face at the strip's foot too.
  useLayoutEffect(() => setTop(Math.max(8, Math.min(props.y, window.innerHeight - (box.current?.offsetHeight ?? 0) - 8))), [props.y]);
  useEffect(() => { box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus(); }, []);
  useEffect(() => {
    const away = (e: Event): void => { if (box.current !== null && !box.current.contains(e.target as Node)) props.onClose(); };
    document.addEventListener("mousedown", away, true);
    window.addEventListener("blur", props.onClose);
    return () => { document.removeEventListener("mousedown", away, true); window.removeEventListener("blur", props.onClose); };
  }, []);
  if (props.bot === undefined) return null;
  const onKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); props.onClose(); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); }
  };
  return (
    <div className="bot-menu" role="menu" aria-label={windowText("moss.bots.menu.bot", { bot: props.bot.name })} ref={box} style={{ left: props.x, top }} onKeyDown={onKey} data-bot-menu={props.bot.id}>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-look onClick={props.onCustomize}>{windowText("moss.bots.customize")}</button>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-settings onClick={props.onSettings}>{windowText("moss.bots.menu.botSettings", { bot: props.bot.name })}</button>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-open onClick={props.onOpen}>{windowText("moss.bots.openConversation")}</button>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-pin onClick={() => props.onPin(props.bot!.pinned !== true)}>{props.bot.pinned === true ? windowText("moss.bots.unpin") : windowText("moss.bots.pin")}</button>
    </div>
  );
}
