// The library: one page with every file of the person's bots, sessions and agents and their own, newest first, in MOSS Code and in MOSS; the coloured tiles make new ones. A
// file picked shows beside the list, with the ways to open it and to its session. It draws what it is given (`entry.tsx` reads it from the engine).
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { MakeMark, MakeTiles, Page, PageKinds, PageLooks, PageMenu, PageRow, PageSearch } from "@waifucave/moss-plugin-sdk/page";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { L, sizeOf, when } from "./strings";
import type { LibraryFilter, LibraryFrom, LibraryItem, LibraryKind, LibraryPreview, LibraryProps, LibraryShown, LibrarySort } from "./types";

export const FILTERS: readonly LibraryFilter[] = ["all", "page", "document", "sheet", "slides", "picture", "video", "other"];
const WHOSE: readonly LibraryFrom[] = ["all", "sessions", "own"];
const SORTS: readonly LibrarySort[] = ["newest", "oldest", "name"];
const FIND = typeof navigator !== "undefined" && /mac/i.test(navigator.platform) ? ["\u2318", "F"] : ["Ctrl", "F"];
const ICONS: Record<LibraryKind, "browser" | "file-text" | "sheet" | "presenter-view" | "image" | "file-video" | "file-audio" | "file"> = {
  page: "browser", document: "file-text", sheet: "sheet", slides: "presenter-view", picture: "image", video: "file-video", sound: "file-audio", file: "file",
};
/** A board and a data page have their own signs. */
const iconOf = (item: LibraryItem) => (/\.whiteboard$/i.test(item.name) ? "board" : /\.datapage$/i.test(item.name) ? "chart" : ICONS[item.kind]) satisfies Parameters<typeof MossIcon>[0]["name"];
const Icon = ({ name, size = 16 }: { name: Parameters<typeof MossIcon>[0]["name"]; size?: number }) => <MossIcon name={name} size={size} className="cl-library__icon" />;

// One observer for all the thumbnails. Start the read directly when a card
// comes near, without rendering it once more just to ask for its preview.
const waiting = new Map<Element, () => void>();
let thumbnails: IntersectionObserver | undefined;
function whenNear(el: Element, read: () => void) {
  if (typeof IntersectionObserver === "undefined") { read(); return; }
  thumbnails ??= new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) waiting.get(e.target)?.();
  }, { rootMargin: "300px" });
  const stop = () => {
    if (!waiting.delete(el)) return;
    thumbnails?.unobserve(el);
    if (!waiting.size) { thumbnails?.disconnect(); thumbnails = undefined; }
  };
  waiting.set(el, () => { stop(); read(); });
  thumbnails.observe(el);
  return stop;
}

function Paper({ item, text, draw }: { item: LibraryItem; text: string; draw: LibraryProps["draw"] }) {
  const drawn = useMemo(() => draw?.(item, text), [draw, item.id, item.name, text]);
  return <span className="cl-library__paper" data-drawn={drawn !== undefined || undefined} inert={drawn !== undefined}>{drawn ?? text}</span>;
}

function Thumb({ item, preview, draw }: { item: LibraryItem; preview: LibraryProps["preview"]; draw: LibraryProps["draw"] }) {
  const box = useRef<HTMLSpanElement>(null);
  const [got, setGot] = useState<LibraryPreview | undefined>(undefined);
  useEffect(() => {
    if (item.off || !box.current) return;
    let live = true;
    const stop = whenNear(box.current, () => {
      preview(item).then((p) => live && setGot(p), () => undefined);
    });
    return () => { live = false; stop?.(); };
  }, [item.off, item.id, item.at, preview]);
  return (
    <span className="cl-library__thumb" ref={box} aria-hidden="true">
      {got?.picture !== undefined ? <img className="cl-library__picture" src={`data:image/jpeg;base64,${got.picture}`} alt="" draggable={false} decoding="async" />
        : got?.text !== undefined && got.text.trim() !== "" ? <Paper item={item} text={got.text} draw={draw} />
          : <span className="cl-library__blank"><Icon name={iconOf(item)} size={24} /></span>}
    </span>
  );
}

/** The name of the session or the chat that made it. */
const titleOf = (item: LibraryItem): string => item.title ?? (item.kept !== undefined && item.session === undefined ? item.kept.bot ?? L.noConversation : undefined) ?? (item.chat === true ? L.untitledChat : L.untitled);
const from = (item: LibraryItem): string => (item.own !== undefined ? L.yours : item.kept?.attached === true ? L.byYou : titleOf(item));
/** Where it is from and when: the environment's name instead of the time while it is off. */
const last = (item: LibraryItem, now: number): string => (item.off === true ? L.off(item.computer) : when(item.at, now));

function File({ item, look, on, props }: { item: LibraryItem; look: LibraryProps["look"]; on: boolean; props: LibraryProps }) {
  const time = last(item, props.now);
  return (
    <li className="cl-library__cell">
      <button type="button" className="cl-library__file" data-look={look} data-off={item.off || undefined} data-item={item.id} aria-current={on ? "true" : undefined} aria-label={`${item.name}, ${L.kind[item.kind]}, ${titleOf(item)}, ${time}`} title={item.name} {...(item.off === true ? {} : props.drag?.(item))} onClick={() => props.onSelect(item)}>
        {look === "grid" ? <Thumb item={item} preview={props.preview} draw={props.draw} /> : <Icon name={iconOf(item)} />}
        <span className="cl-library__name">{item.name}</span>
        <span className="cl-library__under"><span className="cl-library__from">{props.made ? L.kind[item.kind] : from(item)}</span><span className="cl-library__when">{` · ${time}`}</span></span>
      </button>
    </li>
  );
}

/** A GIF's default frame, never putting the animated image on screen while motion is reduced. */
function Gif({ url, name }: { url: string; name: string }) {
  const [motion] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)"));
  const [still, setStill] = useState(motion.matches);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const change = () => setStill(motion.matches);
    motion.addEventListener("change", change);
    change();
    return () => motion.removeEventListener("change", change);
  }, [motion]);
  useEffect(() => {
    const target = canvas.current;
    if (!still || !target) return;
    const image = new Image();
    image.onload = () => {
      target.width = image.naturalWidth;
      target.height = image.naturalHeight;
      target.getContext("2d")?.drawImage(image, 0, 0);
    };
    image.src = url;
    return () => { image.onload = null; };
  }, [still, url]);
  return still ? <canvas ref={canvas} className="cl-library__whole" role="img" aria-label={name} /> : <img className="cl-library__whole" src={url} alt={name} />;
}

/** The same player in the Library and in a file tab. */
export function LibraryMedia({ url, mediaType, name }: { url: string; mediaType: string; name: string }) {
  const [failed, setFailed] = useState<string>();
  if (failed === url) return <p className="cl-library__say" role="alert">{L.noView}</p>;
  if (mediaType === "image/gif") return <Gif url={url} name={name} />;
  if (mediaType.startsWith("image/")) return <img className="cl-library__whole" src={url} alt={name} />;
  const Player = mediaType.startsWith("video/") ? "video" : "audio";
  return <Player key={url} className={Player === "video" ? "cl-library__whole" : "cl-library__sound"} src={url} aria-label={name} controls preload="metadata" onError={() => setFailed(url)} />;
}

function Body({ item, shown, viewer }: { item: LibraryItem; shown: LibraryShown | undefined; viewer?: ReactNode }): ReactNode {
  if (item.off === true) return <p className="cl-library__say">{L.offLong(item.name, item.computer)}</p>;
  if (shown?.why === undefined && viewer !== undefined) return <>{shown?.partsAway === true && <p className="cl-library__say">{L.partsAway}</p>}<div className="cl-library__viewer">{viewer}</div></>;
  if (shown === undefined) return <p className="cl-library__say" role="status">{L.loading}</p>;
  if (shown.why !== undefined) return <p className="cl-library__say" role="alert">{shown.why}</p>;
  if (shown.text !== undefined) return <>{shown.cut === true && <p className="cl-library__say">{L.cut}</p>}<pre className="cl-library__text" data-prose={item.kind === "document" || undefined} tabIndex={0}>{shown.text}</pre></>;
  if (shown.url !== undefined && shown.mediaType !== undefined && /^(image|video|audio)\//.test(shown.mediaType)) return <LibraryMedia url={shown.url} mediaType={shown.mediaType} name={item.name} />;
  return <div className="cl-library__nothing"><Icon name={iconOf(item)} size={32} /><p className="cl-library__say">{L.noView}</p></div>;
}

/** Before a file with changes that aren't saved is left: save it, let them go, or stay. A new one without a name is given one here. */
function Leaving({ item, leaving, named }: { item: LibraryItem; leaving: NonNullable<LibraryProps["leaving"]>; named?: { name: string; onName(name: string): void } }) {
  const [asks] = useState(named !== undefined && named.name.trim() === "");
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (!asks) stay.current?.focus(); }, [asks]);
  const busy = leaving.saving === true;
  return (
    <div className="cl-library__leaving" role="alertdialog" aria-label={L.unsaved(item.name)}>
      <p className="cl-library__say">{L.unsaved(item.name)}</p>
      {asks && named !== undefined && <input className="cl-library__naming" data-asks="" autoFocus aria-label={L.nameIt} value={named.name} placeholder={item.name} maxLength={100} onChange={(e) => named.onName(e.target.value)} />}
      <Answers>
        <Answer onPress={leaving.onLeave} disabled={busy}>{L.leave}</Answer>
        <Answer ref={stay} onPress={leaving.onStay}>{L.stay}</Answer>
        <Answer main keyed onPress={leaving.onSave} disabled={busy}>{L.save}</Answer>
      </Answers>
    </div>
  );
}

/** Before a file is deleted from the library. */
function Deleting({ item, deleting }: { item: LibraryItem; deleting: NonNullable<LibraryProps["deleting"]> }) {
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => keep.current?.focus(), []);
  const asks = L.removeAsk(item.name, item.computer);
  return (
    <div className="cl-library__leaving" role="alertdialog" aria-label={asks}>
      <p className="cl-library__say">{asks}</p>
      <Answers>
        <Answer ref={keep} onPress={deleting.onKeep}>{L.keep}</Answer>
        <Answer main onPress={deleting.onDelete} disabled={deleting.busy === true}>{L.remove}</Answer>
      </Answers>
    </div>
  );
}

function Beside({ item, props }: { item: LibraryItem; props: LibraryProps }) {
  const { editing, leaving } = props;
  const fresh = editing?.name !== undefined;
  const named = editing?.name === undefined || editing.name.trim() === "" ? item.name : editing.name;
  const facts = item.own === undefined ? [...(item.kept?.attached === true ? [L.byYou] : []), ...(props.made ? [] : [titleOf(item)]), ...(item.project === undefined ? [] : [item.project.name]), item.computer, when(item.at, props.now)] : fresh ? [L.notSaved] : [...(item.own.path === undefined ? [item.computer] : [L.yourHome(item.own.folder)]), when(item.at, props.now)];
  return (
    <aside className="cl-library__beside" aria-label={item.name} data-editing={editing !== undefined || undefined}>
      <header className="cl-library__beside-head">
        {fresh && leaving === undefined ? <input className="cl-library__naming" aria-label={L.name} value={editing!.name} placeholder={item.name} maxLength={100} onChange={(e) => editing!.onName(e.target.value)} />
          : <h2 className="cl-library__beside-name" title={named}>{named}</h2>}
        <button type="button" className="cl-library__close" aria-label={L.close} title={L.close} onClick={() => props.onSelect(undefined)}><Icon name="close" /></button>
      </header>
      <p className="cl-library__facts">{[...facts, ...(item.size === undefined ? [] : [sizeOf(item.size)])].join(" · ")}</p>
      {!fresh && <div className="cl-library__acts">
        {item.session !== undefined && !props.made && <button type="button" className="cl-library__act" data-first="" onClick={() => props.onSession(item.session!)}>{item.chat === true ? L.chat : L.session}</button>}
        {item.session === undefined && item.bot !== undefined && props.onBot !== undefined && <button type="button" className="cl-library__act" data-first="" onClick={() => props.onBot!(item.bot!.id)}>{L.chat}</button>}
        {item.own?.path !== undefined && props.onStart !== undefined && <button type="button" className="cl-library__act" data-first="" onClick={() => props.onStart!(item)}>{L.start}</button>}
        {props.onEdit && <button type="button" className="cl-library__act" onClick={props.onEdit}>{L.edit}</button>}
        {item.off !== true && <button type="button" className="cl-library__act" onClick={() => props.onOpen("open")}>{item.kind === "page" ? L.openPage : L.open}</button>}
        {item.off !== true && !item.id.startsWith("k.") && <button type="button" className="cl-library__act" onClick={() => props.onOpen("reveal")}>{L.reveal}</button>}
        {item.off !== true && props.source !== undefined && <button type="button" className="cl-library__act" aria-pressed={props.source.on} onClick={() => props.source!.onChange(!props.source!.on)}>{L.source}</button>}
        {item.kept !== undefined && props.onAskDelete !== undefined && <button type="button" className="cl-library__act" onClick={props.onAskDelete}>{L.remove}</button>}
      </div>}
      {/* A question stands under the buttons: over them it moved them away, and its own answer came under the press that asked it. */}
      {leaving !== undefined && (
        <Leaving item={item} leaving={leaving} {...(editing?.name === undefined ? {} : { named: { name: editing.name, onName: editing.onName } })} />
      )}
      {leaving === undefined && props.deleting !== undefined && <Deleting item={item} deleting={props.deleting} />}
      {props.problem !== undefined && <p className="cl-library__say" role="alert">{props.problem}</p>}
      <div className="cl-library__body"><Body item={item} shown={props.shown} viewer={props.viewer} /></div>
    </aside>
  );
}

/** Keeps a file in the page's view: by the page's own scrolling alone, never that of what is around it. */
function keepInView(card: Element | null | undefined): void {
  const page = card?.closest(".cl-page");
  if (card == null || page == null) return;
  const c = card.getBoundingClientRect(), p = page.getBoundingClientRect();
  if (c.top < p.top) page.scrollTop -= p.top - c.top + AROUND;
  else if (c.bottom > p.bottom) page.scrollTop += Math.min(c.bottom - p.bottom + AROUND, c.top - p.top);
}
const AROUND = 16;

export function Library(props: LibraryProps) {
  const { items, selected, news = [] } = props;
  const files = useRef<HTMLUListElement>(null);
  // A file picked or put away changes how wide the list is, and with it where every file stands: that one stays in view.
  const picked = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const id = selected?.id ?? picked.current;
    picked.current = selected?.id;
    if (id !== undefined) keepInView([...(files.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])].find((e) => e.dataset.item === id)?.parentElement);
  }, [selected?.id]);
  const field = useRef<HTMLInputElement>(null);
  const [end, nearEnd] = [useRef<HTMLDivElement>(null), props.onMore];
  // The next ones come as the end of the list comes near; the button is for whoever gets there by the keyboard.
  const next = useRef(nearEnd);
  next.current = nearEnd;
  useEffect(() => {
    const el = end.current;
    if (!props.more || el === null || typeof IntersectionObserver === "undefined") return;
    const see = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) next.current(); }, { rootMargin: "600px" });
    see.observe(el);
    return () => see.disconnect();
  }, [props.more, items.length]);
  useEffect(() => {
    if (props.made) return;
    const find = (e: globalThis.KeyboardEvent) => { if (e.key.toLowerCase() !== "f" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return; e.preventDefault(); field.current?.select(); field.current?.focus(); };
    document.addEventListener("keydown", find);
    return () => document.removeEventListener("keydown", find);
  }, [props.made]);
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && selected !== undefined) { e.preventDefault(); props.onSelect(undefined); } };
  return (
    <div className="cl-library" data-made={props.made || undefined} data-beside={selected !== undefined || undefined} onKeyDown={onKey}>
      <Page className="cl-library__page" {...(props.made ? {} : { title: L.title, actions: <PageSearch inputRef={field} label={L.search} value={props.query} onChange={props.onQuery} keys={FIND} /> })}>
        <PageRow start={props.made ? undefined : <PageKinds label={L.whose} kinds={(props.whose ?? WHOSE).map((id) => ({ id, title: L.from[id] }))} on={props.from} onPick={props.onFrom} />}>
          {props.bots !== undefined && props.bots.all.length > 1 && <PageMenu label={L.bots} sections={[{ items: [undefined, ...props.bots.all].map((b) => ({ id: b?.id ?? "", label: b?.name ?? L.bots, checked: b?.id === props.bots!.on, onPick: () => props.bots!.onPick(b?.id) })) }]}>{props.bots.all.find((b) => b.id === props.bots!.on)?.name ?? L.bots}</PageMenu>}
          <PageMenu label={L.filters} startOpen={props.menuOpen === "type"} sections={[{ items: FILTERS.map((f) => ({ id: f, label: L.filter[f], checked: f === props.filter, onPick: () => props.onFilter(f) })) }]}>{props.filter === "all" ? L.filters : L.filter[props.filter]}</PageMenu>
          <PageLooks label={L.look} looks={[{ id: "grid", label: L.grid, icon: <Icon name="grid" /> }, { id: "list", label: L.list, icon: <Icon name="list" /> }]} on={props.look} onPick={props.onLook} />
          <PageMenu label={L.sort} icon={<Icon name="filter-lines" />} startOpen={props.menuOpen === "sort"} sections={[{ items: SORTS.map((x) => ({ id: x, label: L.sorts[x], checked: x === props.sort, onPick: () => props.onSort(x) })) }]} />
          {news.length > 0 && !props.made && <PageMenu main label={L.create} startOpen={props.menuOpen === "new"} sections={[
            { items: news.map((n) => ({ id: n.id, label: n.title, icon: <MakeMark makes={n.makes} />, action: true, onPick: () => props.onNew?.(n.id) })) },
            ...(props.onPlugins === undefined ? [] : [{ items: [{ id: "plugins", label: L.plugins, icon: <Icon name="plugin" />, action: true, onPick: props.onPlugins }] }]),
          ]} />}
        </PageRow>
        {!selected && props.problem && <p className="cl-library__say" role="alert">{props.problem}</p>}
        {news.length > 0 && !props.made && selected === undefined && props.query.trim() === "" && props.filter === "all" && props.from !== "sessions" && (
          <MakeTiles title={L.makeNew} makes={news} onMake={(id) => props.onNew?.(id)} {...(props.onPlugins === undefined ? {} : { end: { label: L.plugins, icon: <Icon name="plus" />, onPick: props.onPlugins } })} />
        )}
        {items.length === 0 ? (
          <p className="cl-library__empty" role="status">{props.loading ? L.loading : props.query.trim() !== "" || props.filter !== "all" || props.from !== "all" || props.bots?.on !== undefined ? L.noMatch : props.made ? L.noneMade : props.none ?? L.none}</p>
        ) : (
          <ul ref={files} className="cl-library__files" data-look={props.look} aria-label={L.files}>
            {items.map((i) => <File key={i.id} item={i} look={props.look} on={selected?.id === i.id} props={props} />)}
          </ul>
        )}
        {props.made !== true && props.space !== undefined && props.space.bytes > 0 && <p className="cl-library__space">{L.space(props.space.bytes, props.space.on)}</p>}
        {props.more && <div className="cl-library__end" ref={end}><button type="button" className="cl-library__act" onClick={props.onMore}>{L.more}</button></div>}
      </Page>
      {selected !== undefined && <Beside item={selected} props={props} />}
    </div>
  );
}
