import { windowText } from "./window-text";
// The strip on the right: the bots' strip mirrored, with what belongs to the open bot (its screen, the files it sent, its agents, its
// routines, a computer's screen, the plugins, its settings). It takes the bots' place: while it stands open the bots are away. It
// starts wide enough for each entry's name beside its icon; an entry that shows something widens it and leaves the icons. What it shows
// can take the whole window (`wide`), and comes back.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import * as T from "../../../../plugins/moss/plugins/shell/client/panel-tabs";
import { FileFrame, Library, useFileLook } from "./Library";
import { LibraryMedia } from "../../../../plugins/moss/plugins/panel/client/library/Library";
import { usePreview } from "./previews";
import { SessionBlock } from "./conversation/SessionBlock";
import { endOf } from "./fileName";
import { bridge } from "./bridge";
import { BotIcon } from "./faces/BotIcon";
import { ENVIRONMENT_SCREEN, Routines, SidePanel, type EnvironmentTab } from "./panel/SidePanel";
import type { Attachment, BotRow, CodingSessionNow, PluginRow } from "../shared/view";

export type SideEntry = "screen" | "files" | "agents" | "routines" | "environment" | "plugins";
const ENTRIES: { id: SideEntry; name: string; icon: "monitor" | "library" | "agent" | "calendar" | "laptop" | "plugin" }[] = [
  { id: "screen", get name() { return windowText("moss.bots.dynamic.screen"); }, icon: "monitor" },
  { id: "files", get name() { return windowText("moss.bots.dynamic.library"); }, icon: "library" },
  { id: "agents", get name() { return windowText("moss.bots.dynamic.agents"); }, icon: "agent" },
  { id: "routines", get name() { return windowText("moss.bots.dynamic.routines"); }, icon: "calendar" },
  { id: "environment", get name() { return windowText("moss.bots.dynamic.environment"); }, icon: "laptop" },
  { id: "plugins", get name() { return windowText("moss.bots.dynamic.plugins"); }, icon: "plugin" },
];

/** As long as the strip slides away (window.css, `.window`). */
const AWAY_MS = 320;

export function SideStrip(now: {
  open: boolean; at?: SideEntry; bot: BotRow; /** Every bot: the agents are of all of them. */ bots: readonly BotRow[]; environment: EnvironmentTab;
  /** The file that is looked at, and the bot that sent it where that is not the open one. Without one the Library stands there, as wide as the window. */
  file?: Attachment; owner?: string; wide: boolean; cardsKey?: string;
  onAt: (to: SideEntry | undefined) => void; onFile: (file: Attachment | undefined, owner?: string) => void; onWide: (wide: boolean) => void; onSettings: () => void;
  /** Opens one plugin in Settings. */
  onPlugin: (id: string) => void;
  /** Moves when the routines may have changed. */
  readAgain?: number;
  /** Moves when a plugin or a setting changed. */
  pluginsRev?: number;
  /** Goes to a bot's conversation. */
  onBot: (id: string) => void;
}) {
  // While it slides away it stays as it was: its rows, or the page it showed.
  const was = useRef(now);
  const [there, setThere] = useState(now.open);
  if (now.open) was.current = now;
  if (now.open && !there) setThere(true);
  useEffect(() => {
    if (now.open || !there) return;
    const t = setTimeout(() => setThere(false), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : AWAY_MS);
    return () => clearTimeout(t);
  }, [now.open, there]);
  const props = now.open || !there ? now : was.current;
  const { bot } = props;
  const shown = now.open || there ? ENTRIES.find((e) => e.id === props.at) : undefined;
  const file = shown?.id === "files" ? props.file : undefined;
  const panel = (kind: string): ReactNode => <SidePanel key={`${bot.id}-${kind}`} bot={bot} environment={props.environment} onPlugin={props.onPlugin} kept={new Map([[bot.id, T.front(T.fromKinds([kind]), kind)]])} onClose={() => props.onAt(undefined)} />;
  return (
    <aside id="bot-sidebar" className="side" aria-label={windowText("moss.bots.named.moreOf", { name: bot.name })} data-form={shown === undefined ? "thin" : "wide"} inert={!now.open}>
      {shown !== undefined ? (
        <section className="side__page" data-page={shown.id === "files" && file === undefined ? "library" : undefined}>
          {/* The Library is a page of its own, with its own title: here only the way back to the chat. */}
          {shown.id === "files" && file === undefined ? <header className="side__head side__head--over"><button type="button" className="rail-button" aria-label={windowText("moss.bots.pages.closeLibrary")} title={windowText("moss.bots.pages.backChat")} onClick={() => props.onAt(undefined)}><MossIcon name="close" size={22} /></button></header> : <header className="side__head">
            {file !== undefined ? <button type="button" className="rail-button" aria-label={windowText("moss.bots.allFiles")} title={windowText("moss.bots.allFiles")} onClick={() => props.onFile(undefined)}><MossIcon name="chevron-left" size={22} /></button> : null}
            <h2 title={file?.name}>{file?.name ?? (shown.id === "screen" ? windowText("moss.bots.named.screenOf", { name: bot.name }) : shown.name)}</h2>
            <button type="button" className="rail-button" aria-label={props.wide ? windowText("moss.bots.backBesideTheChat") : windowText("moss.bots.fillTheWindow")} title={props.wide ? windowText("moss.bots.backBesideTheChat") : windowText("moss.bots.fillTheWindow")} aria-pressed={props.wide} onClick={() => props.onWide(!props.wide)}>
              <MossIcon name={props.wide ? "collapse" : "expand"} size={22} />
            </button>
          </header>}
          {file !== undefined ? <FileView key={`${file.seq}-${file.n}`} bot={props.owner ?? bot.id} file={file} />
            : shown.id === "files" ? <Library bots={props.bots} onBot={props.onBot} />
            : shown.id === "plugins" ? <Plugins onPlugin={props.onPlugin} rev={now.pluginsRev ?? 0} />
            : shown.id === "agents" ? <Agents bots={props.bots} />
            : shown.id === "routines" ? <EveryRoutine bots={props.bots} onPlugin={props.onPlugin} {...(now.cardsKey !== undefined ? { cardsKey: now.cardsKey } : {})} {...(now.readAgain !== undefined ? { readAgain: now.readAgain } : {})} />
            : panel(shown.id === "environment" ? ENVIRONMENT_SCREEN : shown.id)}
        </section>
      ) : null}
      <nav className="side__rail">
        {ENTRIES.map((e) => (
          <button key={e.id} type="button" className="rail-button" aria-label={e.name} title={e.name} aria-pressed={props.at === e.id} onClick={() => props.onAt(props.at === e.id ? undefined : e.id)}>
            <MossIcon name={e.icon} size={22} /><span aria-hidden="true">{e.name}</span>
          </button>
        ))}
        <button type="button" className="rail-button side__last" aria-label={windowText("moss.bots.named.settingsOf", { name: bot.name })} title={windowText("moss.bots.named.settingsOf", { name: bot.name })} onClick={props.onSettings}><MossIcon name="controls" size={22} /><span aria-hidden="true">{windowText("moss.bots.settings")}</span></button>
      </nav>
    </aside>
  );
}

/** The one line of a page that holds nothing: what will be there, or what to do. */
const None = ({ children }: { children: ReactNode }) => <p className="side__none">{children}</p>;
const kindOf = (name: string): string => (endOf(name) || "file").toUpperCase();

/** The strip shows the small preview. In a tab the file itself takes its place. */
export function FileView({ bot, file, bare, source, onPage }: { bot: string; file: Attachment; /** Without the two buttons under it: its page has them. */ bare?: boolean; /** An HTML page's source in its place. */ source?: boolean; /** Hears whether the file is shown as a page, which has a source. */ onPage?: (page: boolean) => void }) {
  const [failed, setFailed] = useState<string>();
  const act = (action: "open" | "reveal"): void => {
    const done = file.library !== undefined ? bridge().openShown?.({ ...file, bot }, action) : file.seq === undefined || file.n === undefined ? undefined : bridge().openReplyFile?.(bot, file.seq, file.n, action);
    void done?.then((r) => setFailed(r.why ?? (r.ok ? undefined : windowText("moss.bots.filesMoved"))), () => setFailed(windowText("moss.bots.filesMoved")));
  };
  const small = usePreview(file), { library, seq, n, name, kind } = file;
  const load = useMemo(() => {
    const read = bridge().fileLook;
    if (!bare || !read) return;
    return () => read({ bot, name, kind, ...(library !== undefined ? { library } : {}), ...(seq !== undefined ? { seq } : {}), ...(n !== undefined ? { n } : {}) });
  }, [bare, bot, library, seq, n, name, kind]);
  const whole = useFileLook(load);
  const page = source === true ? undefined : whole?.page, paged = whole?.page !== undefined && whole.text !== undefined;
  useEffect(() => { onPage?.(paged); }, [paged, onPage]);
  const look = whole?.picture !== undefined || whole?.text !== undefined ? whole : small;
  return (
    <div className="side__file">
      <div className="side__sheet" data-kind={file.kind} data-player={page || whole?.media ? "" : undefined}>
        {page ? <FileFrame name={name} src={page} />
          : whole?.media ? <LibraryMedia name={name} {...whole.media} />
          : look?.picture !== undefined ? <img src={look.picture} alt={file.name} /> : look?.text !== undefined ? <pre className="file-page__text">{look.text}</pre> : <p className="side__none"><strong><MossIcon name="file" size={44} />{kindOf(file.name)}</strong>{windowText("moss.bots.openItToSeeItInIts")}</p>}
      </div>
      {(file.n === undefined && file.library === undefined) || bare === true ? null : <footer>
        <button type="button" className="side__do" onClick={() => act("open")}>{windowText("moss.bots.open")}</button>
        <button type="button" className="side__do" onClick={() => act("reveal")}>{windowText("moss.bots.showInFolder")}</button>
        {failed !== undefined ? <p role="alert">{failed}</p> : null}
      </footer>}
    </div>
  );
}

/** This computer's plugins and whether each is on; one opens in Settings. */
function Plugins({ onPlugin, rev }: { onPlugin: (id: string) => void; rev: number }) {
  const [plugins, setPlugins] = useState<readonly PluginRow[] | "unknown">();
  useEffect(() => { let live = true; void bridge().plugins().then((p) => { if (live) setPlugins((now) => (!("waiting" in p) ? p : Array.isArray(now) ? now : "unknown")); }, () => { if (live) setPlugins("unknown"); }); return () => { live = false; }; }, [rev]);
  if (plugins === undefined) return null;
  if (plugins === "unknown") return <None>{windowText("moss.bots.yourEnvironmentCanTBeReachedRight")}</None>;
  if (plugins.length === 0) return <None>{windowText("moss.bots.whatYouAddInSettingsShowsUp")}</None>;
  return <ul className="side__list">{plugins.map((p) => (
    <li key={p.id}><button type="button" onClick={() => onPlugin(p.id)}>
      <span className="found__icon"><MossIcon name="plugin" size={20} /></span>
      <span className="side__words">{p.name}<small>{p.enabled ? windowText("moss.bots.on") : windowText("moss.bots.off")}</small></span>
    </button></li>))}</ul>;
}

/** Every bot's routines, a card for each, and at the foot a search by a routine's name, when it runs or its bot. */
function EveryRoutine({ bots, cardsKey, readAgain, onPlugin }: { bots: readonly BotRow[]; cardsKey?: string; readAgain?: number; onPlugin: (id: string) => void }) {
  const [query, setQuery] = useState(""), q = query.trim().toLowerCase();
  return <div className="side__searched">
    <div className="side__cards" data-routines>
      {bots.map((b) => <Routines key={b.id} front bot={b} onPlugin={onPlugin} query={b.name.toLowerCase().includes(q) ? "" : q} {...(cardsKey !== undefined ? { cardsKey } : {})} {...(readAgain !== undefined ? { readAgain } : {})} />)}
      <None>{q !== "" ? windowText("moss.bots.nothingFound") : windowText("moss.bots.pages.routineExample")}</None>
    </div>
    <div className="library__foot">
      <label><MossIcon name="search" size={18} /><input type="search" aria-label={windowText("moss.bots.pages.searchRoutines")} placeholder={windowText("moss.bots.pages.searchRoutines")} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && query !== "") { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} /></label>
    </div>
  </div>;
}

/** So many of a bot's agents stand there at once, and all that still do something; a press brings the others. Two full rows where two
 *  stand beside each other. */
const FIRST = 4;
/** How often the list is read again while it is looked at. */
const AGAIN_MS = 5_000;
/** The coding agents every bot started: under each bot's face and name its agents, each the block its session has in the conversation.
 *  The bot whose agent moved last stands first. */
function Agents({ bots }: { bots: readonly BotRow[] }) {
  const [agents, setAgents] = useState<readonly CodingSessionNow[] | "unknown">();
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    const read = (): void => {
      if (document.visibilityState === "hidden") return;
      void (bridge().botAgents?.() ?? Promise.resolve(undefined)).then((all) => { if (live) setAgents(all ?? "unknown"); }, () => { if (live) setAgents("unknown"); });
    };
    read();
    const again = setInterval(read, AGAIN_MS);
    return () => { live = false; clearInterval(again); };
  }, []);
  if (agents === undefined) return null;
  if (agents === "unknown") return <None>{windowText("moss.bots.yourEnvironmentCanTBeReachedRight")}</None>;
  // The list has the last to move first, so the cards stand in that order too; in one, what still goes on comes first.
  const going = (a: CodingSessionNow): boolean => a.state === "Running" || a.state === "Waiting" || a.state === "Needs you";
  const groups = [...Map.groupBy(agents, (a) => a.bot)].flatMap(([id, own]) => {
    const bot = bots.find((b) => b.id === id);
    return bot === undefined ? [] : [{ bot, own: [...own.filter(going), ...own.filter((a) => !going(a))] }];
  });
  if (groups.length === 0) return <None>{windowText("moss.bots.whenABotHandsWorkToA")}</None>;
  return <div className="side__cards" data-agents>{groups.map(({ bot, own }) => {
    const all = whole.has(bot.id) || own.length <= FIRST + 1, shown = all ? own : own.filter((a, i) => i < FIRST || going(a));
    return <section key={bot.id} className="agent-blocks">
      <h3><BotIcon bot={bot} mood={bot.mood} size={26} surface="page" /><span>{bot.name}</span></h3>
      <ul>{shown.map((a) => <li key={a.id}><SessionBlock now={a} session={{ id: a.id, title: a.title ?? (a.task ? windowText("moss.bots.session.fork") : typeof a.agent?.name === "string" ? a.agent.name : windowText("moss.bots.session.agent")) }} /></li>)}</ul>
      {all ? null : <button type="button" className="agent-blocks__more" onClick={() => setWhole((w) => new Set(w).add(bot.id))}>{windowText("moss.bots.showAdditional", { count: own.length - shown.length })}</button>}
    </section>;
  })}</div>;
}

/** The button at the very corner that opens it. */
export function SideButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return <button type="button" className="round-button" aria-label={open ? windowText("moss.bots.closeTheSidebar") : windowText("moss.bots.openTheSidebar")} title={windowText("moss.bots.sidebar")} aria-controls="bot-sidebar" aria-expanded={open} onClick={(event) => {
    onOpen();
    if (!open && event.detail === 0) requestAnimationFrame(() => document.querySelector<HTMLElement>("#bot-sidebar:not([inert]) .side__rail button")?.focus({ preventScroll: true }));
  }}><MossIcon name="panel" size={22} /></button>;
}
