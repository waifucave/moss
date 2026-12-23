// The left column (spec §6.10): a search, a "+" that makes a bot from a name, what it should do (if said) and one of the models the person has set
// up (so its first turn has a credential), one row per bot (its living face, its
// name, the last line of its activity, the time and an unread dot), and at the bottom the Plugins page and the person's
// account (MOSS's Settings). Every word a bot wrote is drawn as text, never as markup.
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { MossIcon, UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { Face, MoodWords } from "../faces/Face";
import { bridge, shortTime } from "../bridge";
import { MaterialPicker, type Material } from "../faces/MaterialPicker";
import { Notices } from "./Notices";
import type { BotRow, ModelRow, MossView } from "../../shared/view";

export type Page = { bot: string } | { page: "plugins" | "settings" };

export function BotList(props: { view: MossView; page: Page; onPage: (p: Page) => void; /** A bot's own settings (its panel), from its menu. */ onBotSettings?: (bot: string) => void }) {
  /** A bot's menu: a secondary click on its row, or Shift+F10 / the menu key on it. Its first item is the bot's settings. */
  const [menu, setMenu] = useState<{ bot: string; x: number; y: number } | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [naming, setNaming] = useState(false);
  const [material, setMaterial] = useState<Material>("flat");
  const [name, setName] = useState("");
  /** What the new bot should do, in the person's words: its instructions, changed later on the bot's Instructions tab. */
  const [task, setTask] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  /** The models the person has set up (signed in), for the new bot: its first turn then has a credential. */
  const [models, setModels] = useState<ModelRow[] | "waiting" | undefined>(undefined);
  const [model, setModel] = useState<string>("");
  useEffect(() => {
    if (!naming) return;
    let live = true;
    void bridge().models().then((m) => {
      if (!live) return;
      const ready = "waiting" in m ? "waiting" as const : m.filter((x) => x.ready);
      setModels(ready);
      setModel((now) => ready === "waiting" ? "" : ready.some((x) => x.id === now) ? now : ready[0]?.id ?? "");
    });
    return () => { live = false; };
  }, [naming]);
  const noModel = Array.isArray(models) && models.length === 0;
  const q = query.trim().toLowerCase();
  const bots = props.view.bots.filter((b) => q === "" || b.name.toLowerCase().includes(q) || (b.last?.text.toLowerCase().includes(q) ?? false));
  const selected = "bot" in props.page ? props.page.bot : undefined;
  const make = async (): Promise<void> => {
    const n = name.trim();
    if (n === "" || noModel || models === undefined) return;
    const r = await bridge().createBot(n, model === "" ? undefined : model, material === "flat" ? undefined : { material }, undefined, task.trim() || undefined);
    if (r.ok) {
      close();
      props.onPage({ bot: r.id });
    } else setWhy(r.why);
  };
  const close = (): void => { setNaming(false); setName(""); setTask(""); setWhy(undefined); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "Enter") void make();
    if (e.key === "Escape") close();
  };
  const waiting = props.view.pieces.bots === "waiting";
  return (
    <UltraThinMaterial as="nav" surface="sidebar" className="list" data-col="list" aria-label="Bots">
      <div className="list__top">
        <label className="search">
          <MossIcon name="search" size={15} />
          <input type="search" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search bots" />
        </label>
        <button type="button" className="icon-button" aria-label="New bot" title="New bot" onClick={() => { setMaterial("flat"); setNaming(true); setWhy(undefined); }}>
          <MossIcon name="plus" size={17} />
        </button>
      </div>
      {props.view.botsRun !== undefined ? (
        <p className="list__bots-run" data-bots-run={props.view.botsRun.state} role="status">
          {props.view.botsRun.state === "running"
            ? `Running on ${props.view.botsRun.name ?? "another environment"}`
            : `Paused: can't reach ${props.view.botsRun.name ?? "your other environment"}`}
          {props.view.botsRun.state === "paused" ? (
            <HelpMark
              label="About your paused bots"
              text={`Your bots carry on here as soon as ${props.view.botsRun.name ?? "that environment"} is back. To run them here instead, make this environment the main one in a terminal with \`moss device main set\`, naming this environment.`}
            />
          ) : null}
        </p>
      ) : null}
      {naming ? (
        <div className="new-bot">
          <Face name={name.trim() || "bot"} face={{ material }} mood="idle" size={36} />
          <input autoFocus placeholder="Name your bot" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onKey} aria-label="The new bot's name" maxLength={80} />
          <button type="button" className="text-button" data-make-bot onClick={() => void make()} disabled={name.trim() === "" || noModel || models === undefined}>Make</button>
          <textarea className="new-bot__task" rows={3} maxLength={200_000} placeholder="What should it do?" value={task} onChange={(e) => setTask(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") close(); }} aria-label="What should it do?" aria-describedby="new-bot-task-help" />
          <p className="new-bot__why" id="new-bot-task-help">Optional. You can change it later in its settings.</p>
          {Array.isArray(models) && models.length > 0 ? (
            <select className="new-bot__model" value={model} onChange={(e) => setModel(e.target.value)} aria-label="The new bot's model" data-new-bot-model>
              {models.map((m) => <option key={m.id} value={m.id}>{m.title} · {m.provider}</option>)}
            </select>
          ) : null}
          <MaterialPicker name={name.trim() || "bot"} face={{ material }} onPick={setMaterial} />
          {noModel ? <p className="new-bot__why" role="status" data-new-bot-no-model>No model is set up yet. Sign in to a model's plugin in Settings first.</p> : null}
          {why !== undefined ? <p className="new-bot__why" role="status">{why}</p> : null}
        </div>
      ) : null}
      <ul className="rows">
        {bots.map((b) => <BotItem key={b.id} bot={b} selected={b.id === selected} onOpen={() => props.onPage({ bot: b.id })} onMenu={(x, y) => setMenu({ bot: b.id, x, y })} />)}
      </ul>
      {menu !== undefined ? (
        <BotMenu
          bot={props.view.bots.find((b) => b.id === menu.bot)} x={menu.x} y={menu.y}
          onClose={() => { const id = menu.bot; setMenu(undefined); document.querySelector<HTMLElement>(`[data-bot-row="${CSS.escape(id)}"]`)?.focus(); }}
          onSettings={() => { const id = menu.bot; setMenu(undefined); props.onBotSettings?.(id); }}
          onOpen={() => { const id = menu.bot; setMenu(undefined); props.onPage({ bot: id }); }}
        />
      ) : null}
      {bots.length > 0 && props.view.botsLoading === true ? <p className="list__empty" data-bots-loading>Loading your other bots…</p> : null}
      {bots.length === 0 ? <p className="list__empty">{waiting ? "Waiting for the engine's bots." : props.view.botsLoading === true ? "Loading your bots…" : q !== "" ? "No bot matches." : "No bots yet. Make one with +."}</p> : null}
      <div className="list__bottom">
        {props.view.notices !== undefined ? <Notices notices={props.view.notices} /> : null}
        <button type="button" className={`nav-item${"page" in props.page && props.page.page === "plugins" ? " is-on" : ""}`} onClick={() => props.onPage({ page: "plugins" })}>
          <MossIcon name="grid" size={17} />
          Plugins
        </button>
        <button type="button" className={`nav-item account${"page" in props.page && props.page.page === "settings" ? " is-on" : ""}`} onClick={() => props.onPage({ page: "settings" })}>
          <span className="account__dot" aria-hidden="true">Y</span>
          <span className="account__name">You</span>
          <MossIcon name="gear" className="account__gear" size={17} />
        </button>
      </div>
    </UltraThinMaterial>
  );
}

/** A bot's small menu: its settings first, then its conversation. The arrow keys move between the items; Escape or a press outside closes it. */
function BotMenu(props: { bot: BotRow | undefined; x: number; y: number; onClose: () => void; onSettings: () => void; onOpen: () => void }) {
  const box = useRef<HTMLDivElement>(null);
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
    <div className="bot-menu" role="menu" aria-label={`${props.bot.name}'s menu`} ref={box} style={{ left: props.x, top: props.y }} onKeyDown={onKey} data-bot-menu={props.bot.id}>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-settings onClick={props.onSettings}>{`${props.bot.name}'s settings`}</button>
      <button type="button" role="menuitem" className="bot-menu__item" data-bot-menu-open onClick={props.onOpen}>Open conversation</button>
    </div>
  );
}

function BotItem(props: { bot: BotRow; selected: boolean; onOpen: () => void; onMenu: (x: number, y: number) => void }) {
  const b = props.bot;
  const line = b.last === undefined ? undefined : `${b.last.from === "user" ? "You: " : ""}${b.last.text}`;
  return (
    <li>
      <button type="button" className={`row${props.selected ? " is-on" : ""}${b.unread ? " is-unread" : ""}`} data-bot-row={b.id} onClick={props.onOpen} aria-current={props.selected ? "true" : undefined} aria-haspopup="menu"
        onContextMenu={(e: MouseEvent<HTMLButtonElement>) => { e.preventDefault(); props.onMenu(e.clientX, e.clientY); }}
        onKeyDown={(e) => {
          if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect();
            props.onMenu(r.left + 24, r.bottom - 8);
          }
        }}>
        <Face name={b.name} {...(b.face !== undefined ? { face: b.face } : {})} mood={b.mood} size={44} />
        <span className="row__text">
          <span className="row__head">
            <span className="row__name">{b.name}</span>
            {b.last !== undefined ? <span className="row__time">{shortTime(b.last.at)}</span> : null}
          </span>
          <span className="row__line">
            <MoodWords mood={b.mood} {...(b.tool !== undefined ? { tool: b.tool } : {})} />
            {line !== undefined ? <span className="row__last">{line}</span> : null}
          </span>
        </span>
        {b.unread ? <span className="row__unread" aria-label="Unread" /> : null}
      </button>
    </li>
  );
}
