import { windowText } from "./window-text";
// The Library, in the right sidebar: every file that was sent, by any bot or session and by the person, the newest first (the engine's
// `library.list`). The latest stand in a grid at the top, the older ones as rows of a card under it; at the foot the search and, beside it, what to
// show (a kind of file, one bot's, or the open bot's own folder).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as PressedKey } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { documentIcon } from "../../../../plugins/moss/plugins/shell/client/icons";
import { bridge, shortTime } from "./bridge";
import { dragOf } from "./drags";
import { endOf, shortName } from "./fileName";
import { MAC } from "./keys";
import { BotHome } from "./panel/SidePanel";
import type { Attachment, BotRow, LibraryRow } from "../shared/view";

const KINDS = ["Pictures", "Documents", "Tables", "Other"] as const;
type Kind = (typeof KINDS)[number];
const category = (kind: Kind) => windowText(`moss.bots.library.${kind}`);
const kindOf = (f: LibraryRow): Kind => {
  const ext = endOf(f.name);
  if (f.kind === "picture") return "Pictures";
  if (f.kind === "sheet" || ext === "datapage") return "Tables";
  if (f.kind === "document" || f.kind === "slides" || f.kind === "page" || ext === "whiteboard") return "Documents";
  return "Other";
};
const whose = (f: LibraryRow): string => f.attached === true ? windowText("moss.bots.library.you") : f.own === true ? windowText("moss.bots.library.yours") : f.of ?? "";
/** So many stand in the grid: two rows. */
const LATEST = 6;
/** How soon it asks again: while the engine is still looking, and otherwise for what is sent while the page is open. */
const SOON_MS = 1_000, AGAIN_MS = 10_000;

/** What was drawn of a file already: asked for once while the window is open. */
const looks = new Map<string, Promise<{ picture?: string; text?: string }>>();
export function usePreview(file: Pick<Attachment, "library" | "preview">, want = true): { picture?: string; text?: string } | undefined {
  const [look, setLook] = useState<{ picture?: string; text?: string }>();
  const id = want && file.preview === undefined ? file.library : undefined;
  useEffect(() => {
    if (id === undefined || bridge().libraryPreview === undefined) return;
    let live = true;
    const got = looks.get(id) ?? bridge().libraryPreview!(id).catch(() => ({}));
    looks.set(id, got);
    if (looks.size > 300) looks.delete(looks.keys().next().value!);
    void got.then((l) => { if (live) setLook(l); });
    return () => { live = false; };
  }, [id]);
  return file.preview !== undefined ? { picture: file.preview } : look;
}

function Preview({ row, size }: { row: LibraryRow; size: number }) {
  const picture = usePreview({ library: row.id }, row.kind === "picture" && row.away === undefined)?.picture;
  const [broken, setBroken] = useState(false);
  return <span className="library__preview" data-kind={row.kind === "picture" ? "image" : "file"}>{picture !== undefined && !broken ? <img src={picture} alt="" draggable={false} onError={() => setBroken(true)} />
    : <span style={{ width: size, height: size }}>{documentIcon(row.name)}</span>}</span>;
}

/** A file under the right button, as one that is held on a phone: Delete, and the question before it. */
function FileMenu({ row, x, y, onDelete, onClose }: { row: LibraryRow; x: number; y: number; onDelete: () => Promise<boolean>; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), [asks, setAsks] = useState(false), [failed, setFailed] = useState(false), [at, setAt] = useState({ left: x, top: y });
  // Whole in the window, the question too.
  useLayoutEffect(() => { const el = box.current!; setAt({ left: Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)), top: Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) }); el.querySelector("button")?.focus(); }, [x, y, asks]);
  useEffect(() => {
    const away = (e: Event): void => { if (!box.current!.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", away, true); window.addEventListener("blur", onClose);
    return () => { document.removeEventListener("mousedown", away, true); window.removeEventListener("blur", onClose); };
  }, []);
  const onKey = (e: PressedKey): void => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
  if (!asks) return <div className="bot-menu" ref={box} role="menu" aria-label={row.name} style={at} onKeyDown={onKey}><button type="button" role="menuitem" className="bot-menu__item" onClick={() => setAsks(true)}>{windowText("moss.bots.delete")}</button></div>;
  return (
    <div className="bot-menu library__ask" ref={box} role="alertdialog" aria-label={windowText("moss.bots.named.deleteFile", { name: row.name })} style={at} onKeyDown={onKey}>
      <strong>{windowText("moss.bots.delete")} {row.name}?</strong>
      <p>{windowText("moss.bots.libraryDelete", { on: row.kept!.on })}</p>
      {failed ? <p role="alert">{windowText("moss.bots.itWasnTDeletedTryAgain")}</p> : null}
      <div><button type="button" onClick={onClose}>{windowText("moss.bots.keepIt")}</button><button type="button" onClick={() => { setFailed(false); void onDelete().then((ok) => { if (!ok) setFailed(true); }); }}>{windowText("moss.bots.delete")}</button></div>
    </div>
  );
}

export function Library({ bots, bot, onFile, onHomeFile }: { bots: readonly BotRow[]; /** The open one: its own folder can be looked at here. */ bot: BotRow; onFile: (bot: string, file: Attachment) => void; onHomeFile?: (path: string) => void }) {
  const [items, setItems] = useState<LibraryRow[]>();
  const [next, setNext] = useState<string>();
  const [why, setWhy] = useState<string>();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>();
  const [from, setFrom] = useState<string>();
  const [folder, setFolder] = useState(false);
  const [menu, setMenu] = useState(false);
  const [held, setHeld] = useState<{ row: LibraryRow; x: number; y: number }>();
  // One deleted here doesn't come back from a list that was made before.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const foot = useRef<HTMLDivElement>(null), end = useRef<HTMLParagraphElement>(null), reading = useRef(false);
  const words = query.trim();
  useEffect(() => {
    let live = true, timer: ReturnType<typeof setTimeout> | undefined, first = true;
    const read = async (): Promise<void> => {
      const page = await (bridge().library?.(words) ?? Promise.resolve({ why: "" })).catch(() => ({ why: "" }));
      if (!live) return;
      if ("why" in page) { setWhy(page.why); if (first) { setItems([]); setNext(undefined); } }
      else {
        setWhy(undefined);
        if (first) { setItems(page.asking && page.items.length === 0 ? undefined : page.items); setNext(page.next); }
        // What was scrolled to stays under the newest.
        else setItems((was) => { const now = new Set(page.items.map((i) => i.id)), last = was?.findIndex((i) => i.id === page.items.at(-1)?.id) ?? -1; return [...page.items, ...(was ?? []).slice(last < 0 ? page.items.length : last + 1).filter((i) => !now.has(i.id))]; });
        first = page.asking && page.items.length === 0;
      }
      timer = setTimeout(() => void read(), !("why" in page) && page.asking ? SOON_MS : AGAIN_MS);
    };
    timer = setTimeout(() => void read(), words === "" ? 0 : 200);
    return () => { live = false; clearTimeout(timer); };
  }, [words]);
  // Read on as its end comes into view: what it is narrowed to may lie further back.
  const shown = items?.length ?? 0;
  useEffect(() => {
    const at = end.current;
    if (at === null || next === undefined) return;
    let live = true;
    const watch = new IntersectionObserver((seen) => {
      if (!seen.some((s) => s.isIntersecting) || reading.current) return;
      reading.current = true;
      void (bridge().library?.(words, next) ?? Promise.resolve({ why: "" })).catch(() => ({ why: "" })).then((page) => {
        reading.current = false;
        if (!live || "why" in page) return;
        setItems((was) => { const had = new Set((was ?? []).map((i) => i.id)); return [...(was ?? []), ...page.items.filter((i) => !had.has(i.id))]; });
        setNext(page.next);
      });
    });
    watch.observe(at);
    return () => { live = false; reading.current = false; watch.disconnect(); };
  }, [next, words, shown, folder]);
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event): void => { if (!(e.target instanceof Node) || foot.current?.contains(e.target) !== true) setMenu(false); };
    const key = (e: KeyboardEvent): void => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMenu(false); } };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key, true); };
  }, [menu]);

  const narrowed = words !== "" || kind !== undefined || from !== undefined;
  const found = (items ?? []).filter((i) => !gone.has(i.id) && (kind === undefined || kindOf(i) === kind) && (from === undefined || i.of === from));
  // Pictures alone are all a grid; a search or a filter gives rows, so that names can be read.
  const tiles = kind === "Pictures" ? found : narrowed ? [] : found.slice(0, LATEST), rows = found.slice(tiles.length);
  const senders = [...new Set(bots.map((b) => b.name))].filter((name) => items?.some((i) => i.of === name));
  // It is written to about the file in its tab: the bot that sent it, else the open one.
  const fileOf = (i: LibraryRow): { bot: string; file: Attachment } => ({ bot: bots.find((b) => b.name === i.of)?.id ?? bot.id, file: { name: i.name, kind: i.kind === "picture" ? "image" : "file", library: i.id } });
  const pick = (name: string, on: boolean, set: () => void, folder?: true) => <button key={name} type="button" role="menuitemradio" data-bot-folder={folder} aria-checked={on} onClick={() => { set(); setMenu(false); }}><span>{on ? <MossIcon name="check" size={16} /> : null}</span>{name}</button>;
  const press = (i: LibraryRow) => { const { bot: to, file } = fileOf(i); return { type: "button" as const, title: i.away === undefined ? i.name : windowText("moss.bots.named.awayFile", { name: i.name, away: i.away }), disabled: i.away !== undefined, ...(i.away === undefined ? dragOf({ ...file, bot: to }) : {}), onClick: () => onFile(to, file), ...(i.kept === undefined ? {} : { onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); setHeld({ row: i, x: e.clientX, y: e.clientY }); } }) }; };
  const line = (i: LibraryRow): string => [whose(i), ...(i.away !== undefined ? [windowText("moss.bots.library.off", { on: i.away })] : [endOf(i.name).toUpperCase() || windowText("moss.bots.library.file"), shortTime(i.at)])].filter(Boolean).join(" · ");
  const remove = async (i: LibraryRow): Promise<boolean> => {
    const r = await (bridge().settingsCall?.("library.remove", { files: i.kept!.files }) ?? Promise.resolve({ ok: false as const })).catch(() => ({ ok: false as const }));
    if (r.ok) { setGone((was) => new Set(was).add(i.id)); setHeld(undefined); }
    return r.ok;
  };
  if (folder) return (
    <div className="library">
      <div className="library__scroll">
        <p className="library__chips"><button type="button" aria-label={windowText("moss.bots.named.clearFolder", { name: bot.name })} onClick={() => setFolder(false)}>{bot.name}{windowText("moss.bots.sFolder")}<MossIcon name="close" size={14} /></button></p>
        <BotHome key={bot.id} bot={bot.id} title={windowText("moss.bots.named.folderOf", { name: bot.name })} {...(onHomeFile !== undefined ? { onFile: onHomeFile } : {})} />
        {bridge().openShown !== undefined ? <button type="button" className="library__show" onClick={() => void bridge().openShown!({ bot: bot.id, name: "", kind: "file", path: "" }, "reveal")}>{MAC ? windowText("moss.bots.showInFinder") : windowText("moss.bots.showInFolder")}</button> : null}
      </div>
    </div>
  );
  return (
    <div className="library">
      <div className="library__scroll">
        {kind !== undefined || from !== undefined ? <p className="library__chips">
          {kind !== undefined ? <button type="button" aria-label={windowText("moss.bots.named.clearKind", { kind: category(kind) })} onClick={() => setKind(undefined)}>{category(kind)}<MossIcon name="close" size={14} /></button> : null}
          {from !== undefined ? <button type="button" aria-label={windowText("moss.bots.named.clearSource", { from })} onClick={() => setFrom(undefined)}>{from}<MossIcon name="close" size={14} /></button> : null}
        </p> : null}
        {tiles.length > 0 ? <ul className="library__grid">{tiles.map((i) => <li key={i.id}><button {...press(i)}><Preview row={i} size={28} /><b>{shortName(i.name)}</b><small>{i.away === undefined ? whose(i) : windowText("moss.bots.named.offline", { away: i.away })}</small></button></li>)}</ul> : null}
        {rows.length > 0 ? <>{tiles.length > 0 ? <h3>{windowText("moss.bots.earlier")}</h3> : null}<ul className="library__rows">{rows.map((i) => <li key={i.id}><button {...press(i)}><Preview row={i} size={20} />
          <span className="side__words"><span>{shortName(i.name)}</span><small>{line(i)}</small></span></button></li>)}</ul></> : null}
        {items !== undefined && found.length === 0 && next === undefined ? <p className="side__none">{why !== undefined ? windowText("moss.bots.yourEnvironmentCanTBeReachedRight") : narrowed ? windowText("moss.bots.nothingFound") : windowText("moss.bots.whatYourBotsSendYouShowsUp")}</p> : null}
        {next !== undefined ? <p ref={end} className="library__on" aria-hidden="true" /> : null}
      </div>
      <div className="library__foot" ref={foot}>
        <label><MossIcon name="search" size={18} /><input type="search" aria-label={windowText("moss.bots.searchFiles")} placeholder={windowText("moss.bots.searchFiles")} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query !== "") { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} /></label>
        <button type="button" className="library__filter" aria-label={windowText("moss.bots.filter")} title={windowText("moss.bots.filter")} aria-haspopup="menu" aria-expanded={menu} data-on={kind !== undefined || from !== undefined || undefined} onClick={() => setMenu((m) => !m)}><MossIcon name="filter-lines" size={20} /></button>
        {menu ? <div className="library__menu" role="menu" aria-label={windowText("moss.bots.filter")}>
          {pick(windowText("moss.bots.library.allKinds"), kind === undefined, () => setKind(undefined))}{KINDS.filter((k) => items?.some((i) => kindOf(i) === k)).map((k) => pick(category(k), kind === k, () => setKind(k)))}
          <hr />{pick(windowText("moss.bots.library.allBots"), from === undefined, () => setFrom(undefined))}{senders.map((name) => pick(name, from === name, () => setFrom(name)))}
          {/* The open bot's own folder: the controller's choice of 2026-12-24, all of it in this entry and the page below. */}
          <hr />{pick(windowText("moss.bots.dynamic.folder", { name: bot.name }), false, () => setFolder(true), true)}
        </div> : null}
      </div>
      {held !== undefined ? <FileMenu key={held.row.id} {...held} onDelete={() => remove(held.row)} onClose={() => setHeld(undefined)} /> : null}
    </div>
  );
}
