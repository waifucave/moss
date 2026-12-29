import { windowText } from "../window-text";
// The search the strip's magnifier opens, as on the iPad: a sheet over the window, its tabs in the top row beside Done, the field
// under them. Its top stays where it is; it grows downwards with what is found, up to a limit, and then scrolls. "All" finds bots by name and what was said; the others list what the conversations hold, newest first, and the words typed
// narrow it. The arrow keys choose, Return opens what is chosen; with nothing chosen it closes, as Done does, which then wears its sign.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { placeInText, plainWords, searchWords } from "@waifucave/moss-plugin-sdk/plain";
import { MossIcon, windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { Face } from "../faces/Face";
import { bridge, shortTime } from "../bridge";
import { KeyCap, ReturnSign } from "../ReturnSign";
import type { BotRow, Message } from "../../shared/view";

type Kind = "all" | "chats" | "images" | "files" | "links";
const KINDS: { id: Kind; name: string; hint: string }[] = [
  { id: "all", get name() { return windowText("moss.bots.find.nameAll"); }, get hint() { return windowText("moss.bots.find.hintAll"); } }, { id: "chats", get name() { return windowText("moss.bots.find.nameChats"); }, get hint() { return windowText("moss.bots.find.hintChats"); } },
  { id: "images", get name() { return windowText("moss.bots.find.nameImages"); }, get hint() { return windowText("moss.bots.find.hintSearchImages"); } }, { id: "files", get name() { return windowText("moss.bots.find.nameFiles"); }, get hint() { return windowText("moss.bots.find.hintSearchFiles"); } }, { id: "links", get name() { return windowText("moss.bots.find.nameLinks"); }, get hint() { return windowText("moss.bots.find.hintSearchLinks"); } },
];
interface Said { bot: BotRow; m: Message; words: string; /** Its words as the search compares them. */ low: string; links: string[] }
interface Row { key: string; bot: string; message?: string; draw: ReactNode }

/** A message's words on one line, without Markdown's signs. */
const plain = (text: string): string => text.split(/\n+/).map((l) => l.replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+|```.*$)/, "")).join(" ")
  .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "").replace(/\*(\S[^*]*?)\*/g, "$1").trim();
const linksOf = (text: string): string[] => [...new Set((text.match(/https?:\/\/[^\s<>()[\]"'`]+/g) ?? []).map((l) => l.replace(/[.,;:!?]+$/, "")))];

/** How often a conversation that can't be read now is asked again, and how soon. A seam for the tests. */
export const PACE = { againMs: 1_000, tries: 5 };
/** So many rows are drawn at first, and so many more as the person comes near their end: a common word is in thousands of messages. */
const ROWS = 100;

/** Every conversation, the newest page of each bot first. Reading back from past the end leaves the open conversation the one the engine
 *  sends live: a read without `before` would move that to the bot read. */
async function readAll(bots: readonly BotRow[], live: () => boolean, got: (more: Said[]) => void, missed: (bots: BotRow[]) => void): Promise<void> {
  let pages = bots.map((bot) => ({ bot, before: Number.MAX_SAFE_INTEGER, failed: 0 }));
  // The ones that can't be read now, asked again when the others are through, with a moment between.
  let late: typeof pages = [];
  const never: BotRow[] = [];
  while (pages.length > 0 && live()) {
    const next: typeof pages = [];
    for (const { bot, before, failed } of pages) {
      if (!live()) return;
      const page = await bridge().conversation(bot.id, before).catch(() => ({ waiting: true as const }));
      if (!live()) return;
      // One that can't be read now holds up none of the others.
      if ("waiting" in page) { if (failed + 1 < PACE.tries) late.push({ bot, before, failed: failed + 1 }); else never.push(bot); continue; }
      got(page.messages.filter((m) => m.from === "user" || m.from === "bot").map((m) => { const words = plain(m.text); return { bot, m, words, low: plainWords(words), links: linksOf(m.text) }; }));
      if (page.hasMore && page.before !== undefined && page.before < before) next.push({ bot, before: page.before, failed: 0 });
    }
    if (next.length === 0 && late.length > 0) {
      await new Promise((go) => setTimeout(go, PACE.againMs));
      pages = late;
      late = [];
    } else pages = next;
  }
  if (never.length > 0 && live()) missed(never);
}

function Excerpt({ said, q }: { said: Said; q: readonly string[] }) {
  const { words, low } = said;
  // Where the words stand together, else the first of them.
  const whole = q.join(" "), first = low.includes(whole) ? whole : [...q].sort((a, b) => low.indexOf(a) - low.indexOf(b))[0] ?? "";
  if (first === "") return <>{words}</>;
  const at = placeInText(words, low.indexOf(first)), end = placeInText(words, low.indexOf(first) + first.length);
  const near = Math.max(0, at - 40), space = words.slice(near, at).indexOf(" ");
  const from = near === 0 ? 0 : space < 0 ? at : near + space + 1;
  return <>{words.slice(from, at)}<mark>{words.slice(at, end)}</mark>{words.slice(end)}</>;
}

export function Finder(props: { bots: BotRow[]; empty: string; opener: () => HTMLElement | null; onOpen: (bot: string, message?: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [at, setAt] = useState<number>();
  const [said, setSaid] = useState<Said[]>([]);
  const [reading, setReading] = useState(false);
  /** The bots whose conversation couldn't be read, all of it or its older part. */
  const [missed, setMissed] = useState<readonly BotRow[]>([]);
  const q = query.trim();
  const wanted = useMemo(() => searchWords(q), [q]);
  const inLow = (low: string): boolean => wanted.every((w) => low.includes(w));
  const has = (text: string): boolean => wanted.length === 0 || inLow(plainWords(text));
  const [drawn, setDrawn] = useState(ROWS);
  // The conversations are read once, when something first needs them.
  const [needed, setNeeded] = useState(false);
  useEffect(() => { if (q !== "" || kind !== "all") setNeeded(true); }, [q, kind]);
  useEffect(() => {
    if (!needed) return;
    let live = true;
    setReading(true);
    void readAll(props.bots, () => live, (more) => setSaid((now) => [...now, ...more].sort((a, b) => b.m.at - a.m.at)), setMissed).catch(() => {}).finally(() => { if (live) setReading(false); });
    return () => { live = false; setSaid([]); setMissed([]); };
  }, [needed]);

  const rows = useMemo((): Row[] => {
    const piece = (s: Said, n: string, icon: "file" | "link", name: string, line?: string): Row => ({ key: `${s.bot.id}/${s.m.id}/${n}`, bot: s.bot.id, message: s.m.id, draw: <>
      <span className="found__icon"><MossIcon name={icon} size={20} /></span>
      <span className="found__text"><span className="found__name">{name}</span>{line !== undefined ? <small>{line}</small> : null}<small>{s.bot.name} · {shortTime(s.m.at)}</small></span>
    </> });
    if (kind === "images" || kind === "files") {
      return said.flatMap((s) => (s.m.files ?? []).filter((f) => (f.kind === "image") === (kind === "images") && has(`${f.name} ${s.bot.name}`)).map((f, i): Row => kind === "files" ? piece(s, String(i), "file", f.name)
        : { key: `${s.bot.id}/${s.m.id}/${i}`, bot: s.bot.id, message: s.m.id, draw: <>
          <span className="found__picture">{f.preview !== undefined ? <img src={f.preview} alt="" /> : <MossIcon name="image" size={24} />}</span>
          <span className="found__name">{f.name}</span><small>{s.bot.name}</small>
        </> }));
    }
    if (kind === "links") return said.flatMap((s) => s.links.flatMap((l, i) => {
      if (!has(`${l} ${s.bot.name}`)) return [];
      // The words in a chat can include half an address. Keep the rest of the results usable.
      try { return [piece(s, String(i), "link", new URL(l).host, l)]; } catch { return []; }
    }));
    const bots = kind === "all" ? props.bots.filter((b) => has(b.name)) : [];
    const chats = kind === "chats" || q !== "" ? said.filter((s) => s.words !== "" && inLow(s.low)) : [];
    return [
      ...bots.map((b): Row => ({ key: b.id, bot: b.id, draw: <><Face name={b.name} {...(b.face !== undefined ? { face: b.face } : {})} mood={b.mood} size={32} surface="page" /><span className="found__name">{b.name}</span></> })),
      ...chats.map((s): Row => ({ key: `${s.bot.id}/${s.m.id}`, bot: s.bot.id, message: s.m.id, draw: <>
        <Face name={s.bot.name} {...(s.bot.face !== undefined ? { face: s.bot.face } : {})} mood="idle" size={32} surface="page" />
        <span className="found__text">
          <span className="found__head"><b>{s.m.from === "user" ? windowText("moss.bots.named.youTo", { name: s.bot.name }) : s.bot.name}</b><small>{shortTime(s.m.at)}</small></span>
          <span className="found__said"><Excerpt said={s} q={wanted} /></span>
        </span>
      </> })),
    ];
  }, [props.bots, said, kind, q]);

  const on = rows.length === 0 ? undefined : at !== undefined ? Math.min(at, rows.length - 1) : q !== "" ? 0 : undefined;
  const open = (r: Row): void => props.onOpen(r.bot, r.message);
  const go = (to: number): void => {
    const shown = Math.min(drawn, rows.length), next = to < 0 ? shown - 1 : to % rows.length;
    if (next >= shown) setDrawn(drawn + ROWS);
    walked.current = true;
    setAt(next);
  };
  // (The row walked to may only just have been drawn.)
  const walked = useRef(false);
  useLayoutEffect(() => {
    if (!walked.current) return;
    walked.current = false;
    document.getElementById(`find-${on}`)?.scrollIntoView?.({ block: "nearest" });
  }, [on, drawn]);
  /** Another question: from the top again. */
  const anew = (): void => { setAt(undefined); setDrawn(ROWS); };
  const close = (): void => { props.onClose(); props.opener()?.focus(); };
  const onKey = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (!(e.target instanceof HTMLInputElement)) return;
    else if (e.key === "ArrowDown" && rows.length > 0) { e.preventDefault(); go(on === undefined ? 0 : on + 1); }
    else if (e.key === "ArrowUp" && rows.length > 0) { e.preventDefault(); go(on === undefined ? rows.length - 1 : on - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if (on === undefined) close(); else open(rows[on]!); }
  };
  // As tall as what is found: read off the results, so it can glide to its next height.
  const results = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState<number>();
  useLayoutEffect(() => {
    const el = results.current;
    if (el === null) return;
    const read = (): void => setTall(el.offsetHeight);
    read();
    if (typeof ResizeObserver !== "function") return;
    const seen = new ResizeObserver(read);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const look = KINDS.findIndex((k) => k.id === kind);
  return (
    <div className="finder-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="finder" role="dialog" aria-modal="true" aria-label={windowText("moss.bots.search")} onKeyDown={onKey}>
        <div className="finder__top">
          <div className="finder__tabs" role="tablist" aria-label={windowText("moss.bots.lookIn")} style={{ "--at": look } as CSSProperties}>
            <span className="finder__mark" aria-hidden="true" />
            {/* The field keeps the keyboard. */}
            {KINDS.map((k) => <button key={k.id} type="button" role="tab" aria-selected={k.id === kind} onMouseDown={(e) => e.preventDefault()} onClick={() => { setKind(k.id); anew(); }}>{k.name}</button>)}
          </div>
          <button type="button" className="finder__done" aria-label={windowText("moss.bots.done")} title={windowText("moss.bots.done")} onClick={close}>{windowText("moss.bots.done")}{on === undefined ? <KeyCap /> : null}</button>
        </div>
        <label className="search">
          <MossIcon name="search" size={18} />
          <input type="search" autoFocus placeholder={KINDS[look]!.hint} value={query} onChange={(e) => { setQuery(e.target.value); anew(); }}
            role="combobox" aria-label={windowText("moss.bots.search")} aria-expanded="true" aria-controls="find-list" aria-activedescendant={on !== undefined ? `find-${on}` : undefined} />
        </label>
        <div className="finder__scroll" style={tall !== undefined ? { height: tall } : undefined} onScroll={(e) => { const el = e.currentTarget; if (rows.length > drawn && el.scrollHeight - el.scrollTop - el.clientHeight < 600) setDrawn(drawn + ROWS); }}><div ref={results}>
        <ul className={`finder__list${kind === "images" ? " finder__list--grid" : ""}`} role="listbox" id="find-list" aria-label={windowText("moss.bots.results")}>
          {rows.slice(0, drawn).map((r, i) => (
            <li key={r.key} id={`find-${i}`} role="option" aria-selected={i === on} className={`found${i === on ? " is-on" : ""}`} data-find={r.key} onClick={() => open(r)}>
              {r.draw}{i === on && kind !== "images" ? <ReturnSign size={18} /> : null}
            </li>
          ))}
        </ul>
        {rows.length === 0 ? <p className="finder__none" role="status">{reading ? windowText("moss.bots.searching") : q !== "" ? windowText("moss.bots.named.noResultsFor", { query: query.trim() }) : kind === "all" ? props.empty : windowText("moss.bots.named.noKind", { kind: KINDS[look]!.name.toLowerCase() })}</p> : null}
        {missed.length > 0 && (q !== "" || kind !== "all") ? <p className="finder__none" role="status" data-missed>{windowText("moss.bots.find.missed", { names: new Intl.ListFormat(windowLanguage(), { type: "conjunction" }).format(missed.map((b) => b.name)) })}</p> : null}
        </div></div>
      </div>
    </div>
  );
}
