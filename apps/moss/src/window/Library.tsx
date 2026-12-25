// The Library, in the right sidebar: every file that was sent, by any bot, the newest first. The latest stand in a grid at the top, the older
// ones as rows of a card under it; at the foot the search and, beside it, what to show (a kind of file, one bot's).
import { useEffect, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { documentIcon } from "../../../../plugins/moss/plugins/shell/client/icons";
import { bridge, shortTime } from "./bridge";
import { dragOf } from "./drags";
import { shortName } from "./fileName";
import type { Attachment, BotRow } from "../shared/view";

const KINDS = ["Pictures", "Documents", "Tables", "Other"] as const;
type Kind = (typeof KINDS)[number];
const endOf = (name: string): string => (/\.([a-z0-9]{1,8})$/i.exec(name)?.[1] ?? "").toLowerCase();
const kindOf = (f: Attachment): Kind => {
  const end = endOf(f.name);
  if (f.kind === "image" || /^(jpe?g|png|gif|heic|webp|svg)$/.test(end)) return "Pictures";
  return /^(pdf|docx?|pages|md|txt|rtf|html?|pptx?|key)$/.test(end) ? "Documents" : /^(csv|tsv|xlsx?|numbers)$/.test(end) ? "Tables" : "Other";
};
interface Item { key: string; bot: BotRow; file: Attachment; at: number }
function Preview({ file, size }: { file: Attachment; size: number }) {
  return <span className="library__preview" data-kind={file.kind}>{file.preview !== undefined && file.kind === "image" ? <img src={file.preview} alt="" draggable={false} />
    : <span style={{ width: size, height: size }}>{documentIcon(file.name)}</span>}</span>;
}

export function Library({ bots, onFile }: { bots: readonly BotRow[]; onFile: (bot: string, file: Attachment) => void }) {
  const [items, setItems] = useState<Item[]>();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>();
  const [from, setFrom] = useState<string>();
  const [menu, setMenu] = useState(false);
  const foot = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null);
  /** So many stand beside each other in the grid; it has two full rows of the latest. */
  const [columns, setColumns] = useState(3);
  useEffect(() => {
    if (scroll.current === null) return;
    const seen = new ResizeObserver(([e]) => { if (e !== undefined) setColumns(Math.max(3, Math.floor((e.contentRect.width + 10) / 118))); });
    seen.observe(scroll.current);
    return () => seen.disconnect();
  }, []);
  useEffect(() => {
    let live = true;
    void (async () => {
      const all: Item[] = [];
      // Read from past the end, so the open conversation stays the one the engine sends live (as the search does).
      let pages = bots.map((bot) => ({ bot, before: Number.MAX_SAFE_INTEGER }));
      while (pages.length > 0 && live) {
        const next: typeof pages = [];
        for (const { bot, before } of pages) {
          const page = await bridge().conversation(bot.id, before).catch(() => ({ waiting: true as const }));
          if (!live) return;
          if ("waiting" in page) continue;
          for (const m of page.messages) for (const [i, file] of (m.from === "bot" ? m.files ?? [] : []).entries()) all.push({ key: `${bot.id}/${m.id}/${i}`, bot, file, at: m.at });
          if (page.hasMore && page.before !== undefined && page.before < before) next.push({ bot, before: page.before });
        }
        setItems([...all].sort((a, b) => b.at - a.at));
        pages = next;
      }
    })();
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event): void => { if (!(e.target instanceof Node) || foot.current?.contains(e.target) !== true) setMenu(false); };
    const key = (e: KeyboardEvent): void => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setMenu(false); } };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", key, true); };
  }, [menu]);

  const q = query.trim().toLowerCase(), narrowed = q !== "" || kind !== undefined || from !== undefined;
  const found = (items ?? []).filter((i) => (kind === undefined || kindOf(i.file) === kind) && (from === undefined || i.bot.id === from) && (q === "" || i.file.name.toLowerCase().includes(q) || i.bot.name.toLowerCase().includes(q)));
  // Pictures alone are all a grid; a search or a filter gives rows, so that names can be read.
  const tiles = kind === "Pictures" ? found : narrowed ? [] : found.slice(0, 2 * columns), rows = found.slice(tiles.length);
  const senders = bots.filter((b) => items?.some((i) => i.bot.id === b.id));
  const pick = (name: string, on: boolean, set: () => void) => <button key={name} type="button" role="menuitemradio" aria-checked={on} onClick={() => { set(); setMenu(false); }}><span>{on ? <MossIcon name="check" size={16} /> : null}</span>{name}</button>;
  const press = (i: Item) => ({ type: "button" as const, title: i.file.name, ...dragOf({ ...i.file, bot: i.bot.id }), onClick: () => onFile(i.bot.id, i.file) });
  return (
    <div className="library">
      <div ref={scroll} className="library__scroll">
        {kind !== undefined || from !== undefined ? <p className="library__chips">
          {kind !== undefined ? <button type="button" aria-label={`${kind}, remove`} onClick={() => setKind(undefined)}>{kind}<MossIcon name="close" size={14} /></button> : null}
          {from !== undefined ? <button type="button" aria-label={`${bots.find((b) => b.id === from)?.name}, remove`} onClick={() => setFrom(undefined)}>{bots.find((b) => b.id === from)?.name}<MossIcon name="close" size={14} /></button> : null}
        </p> : null}
        {tiles.length > 0 ? <ul className="library__grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{tiles.map((i) => <li key={i.key}><button {...press(i)}><Preview file={i.file} size={28} /><b>{shortName(i.file.name)}</b><small>{i.bot.name}</small></button></li>)}</ul> : null}
        {rows.length > 0 ? <>{tiles.length > 0 ? <h3>Earlier</h3> : null}<ul className="library__rows" data-narrow={columns === 3 || undefined}>{rows.map((i) => <li key={i.key}><button {...press(i)}><Preview file={i.file} size={20} />
          <span className="side__words"><span>{shortName(i.file.name)}</span><small>{[i.bot.name, ...(columns > 3 ? [endOf(i.file.name).toUpperCase() || "File"] : []), shortTime(i.at)].join(" · ")}</small></span></button></li>)}</ul></> : null}
        {items !== undefined && found.length === 0 ? <p className="side__none">{narrowed ? "Nothing found." : "What your bots send you shows up here."}</p> : null}
      </div>
      <div className="library__foot" ref={foot}>
        <label><MossIcon name="search" size={18} /><input type="search" aria-label="Search files" placeholder="Search files" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query !== "") { e.preventDefault(); e.stopPropagation(); setQuery(""); } }} /></label>
        <button type="button" className="library__filter" aria-label="Filter" title="Filter" aria-haspopup="menu" aria-expanded={menu} data-on={kind !== undefined || from !== undefined || undefined} onClick={() => setMenu((m) => !m)}><MossIcon name="filter-lines" size={20} /></button>
        {menu ? <div className="library__menu" role="menu" aria-label="Filter">
          {pick("All kinds", kind === undefined, () => setKind(undefined))}{KINDS.filter((k) => items?.some((i) => kindOf(i.file) === k)).map((k) => pick(k, kind === k, () => setKind(k)))}
          <hr />{pick("All bots", from === undefined, () => setFrom(undefined))}{senders.map((b) => pick(b.name, from === b.id, () => setFrom(b.id)))}
        </div> : null}
      </div>
    </div>
  );
}
