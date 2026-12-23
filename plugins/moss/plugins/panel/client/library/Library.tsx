// The library: one page with what every coding session made, newest first. Its kinds are the filters; a file picked shows beside the
// list, with the ways to open it and to its session. It draws what it is given (`entry.tsx` reads it from the engine).
import { ChoiceMenu } from "@waifucave/moss-plugin-sdk/choice-menu";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { L, sizeOf, when } from "./strings";
import type { LibraryFilter, LibraryItem, LibraryKind, LibraryPreview, LibraryProps, LibraryShown } from "./types";

export const FILTERS: readonly LibraryFilter[] = ["all", "page", "document", "sheet", "slides", "picture", "video", "other"];
const ICONS: Record<LibraryKind, "browser" | "file-text" | "sheet" | "presenter-view" | "image" | "file-video" | "file-audio" | "file"> = {
  page: "browser", document: "file-text", sheet: "sheet", slides: "presenter-view", picture: "image", video: "file-video", sound: "file-audio", file: "file",
};
const Icon = ({ name, size = 16 }: { name: Parameters<typeof MossIcon>[0]["name"]; size?: number }) => <MossIcon name={name} size={size} className="cl-library__icon" />;

/** True once the element has come near the view (at once where that can't be told). */
function useNear(on: boolean): [(el: Element | null) => void, boolean] {
  const [near, setNear] = useState(false);
  const [el, setEl] = useState<Element | null>(null);
  useEffect(() => {
    if (!on || el === null || near) return;
    if (typeof IntersectionObserver === "undefined") return setNear(true);
    const see = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "300px" });
    see.observe(el);
    return () => see.disconnect();
  }, [el, on, near]);
  return [setEl, near];
}

function Thumb({ item, preview }: { item: LibraryItem; preview: LibraryProps["preview"] }) {
  const [box, near] = useNear(item.off !== true);
  const [got, setGot] = useState<LibraryPreview | undefined>(undefined);
  useEffect(() => {
    if (!near) return;
    let live = true;
    preview(item).then((p) => live && setGot(p), () => undefined);
    return () => { live = false; };
  }, [near, item.id, item.at, preview]);
  return (
    <span className="cl-library__thumb" ref={box} aria-hidden="true">
      {got?.picture !== undefined ? <img className="cl-library__picture" src={`data:image/jpeg;base64,${got.picture}`} alt="" decoding="async" />
        : got?.text !== undefined && got.text.trim() !== "" ? <span className="cl-library__paper">{got.text}</span>
          : <span className="cl-library__blank"><Icon name={ICONS[item.kind]} size={24} /></span>}
    </span>
  );
}

const from = (item: LibraryItem): string => (item.own !== undefined ? L.yours : item.title ?? L.untitled);
/** Where it is from and when: the environment's name instead of the time while it is off. */
const last = (item: LibraryItem, now: number): string => (item.off === true ? L.off(item.computer) : when(item.at, now));

function File({ item, look, on, props }: { item: LibraryItem; look: LibraryProps["look"]; on: boolean; props: LibraryProps }) {
  return (
    <li className="cl-library__cell">
      <button type="button" className="cl-library__file" data-look={look} data-off={item.off || undefined} data-item={item.id} aria-current={on ? "true" : undefined} aria-label={`${item.name}, ${L.kind[item.kind]}, ${item.title ?? L.untitled}, ${last(item, props.now)}`} title={item.name} onClick={() => props.onSelect(item)}>
        {look === "grid" ? <Thumb item={item} preview={props.preview} /> : <Icon name={ICONS[item.kind]} />}
        <span className="cl-library__name">{item.name}</span>
        <span className="cl-library__under"><span className="cl-library__from">{from(item)}</span><span className="cl-library__when">{` · ${last(item, props.now)}`}</span></span>
      </button>
    </li>
  );
}

function Body({ item, shown, viewer }: { item: LibraryItem; shown: LibraryShown | undefined; viewer?: ReactNode }): ReactNode {
  if (item.off === true) return <p className="cl-library__say">{L.offLong(item.name, item.computer)}</p>;
  if (shown?.why === undefined && viewer !== undefined) return <>{shown?.partsAway === true && <p className="cl-library__say">{L.partsAway}</p>}<div className="cl-library__viewer">{viewer}</div></>;
  if (shown === undefined) return <p className="cl-library__say" role="status">{L.loading}</p>;
  if (shown.why !== undefined) return <p className="cl-library__say" role="alert">{shown.why}</p>;
  if (shown.text !== undefined) return <>{shown.cut === true && <p className="cl-library__say">{L.cut}</p>}<pre className="cl-library__text" data-prose={item.kind === "document" || undefined} tabIndex={0}>{shown.text}</pre></>;
  if (shown.url !== undefined && shown.mediaType?.startsWith("image/")) return <img className="cl-library__whole" src={shown.url} alt={item.name} />;
  if (shown.url !== undefined && shown.mediaType?.startsWith("video/")) return <video className="cl-library__whole" src={shown.url} controls />;
  if (shown.url !== undefined && shown.mediaType?.startsWith("audio/")) return <audio className="cl-library__sound" src={shown.url} controls />;
  return <div className="cl-library__nothing"><Icon name={ICONS[item.kind]} size={32} /><p className="cl-library__say">{L.noView}</p></div>;
}

function Beside({ item, props }: { item: LibraryItem; props: LibraryProps }) {
  const { editing, leaving } = props;
  const fresh = editing?.name !== undefined;
  const facts = item.own === undefined ? [item.title ?? L.untitled, ...(item.project === undefined ? [] : [item.project.name]), item.computer, when(item.at, props.now)] : fresh ? [L.notSaved] : [...(item.own.path === undefined ? [item.computer] : [L.yourHome(item.own.folder)]), when(item.at, props.now)];
  return (
    <aside className="cl-library__beside" aria-label={item.name} data-editing={editing !== undefined || undefined}>
      <header className="cl-library__beside-head">
        {fresh ? <input className="cl-library__naming" aria-label={L.name} value={editing!.name} placeholder={item.name} maxLength={100} onChange={(e) => editing!.onName(e.target.value)} />
          : <h2 className="cl-library__beside-name" title={item.name}>{item.name}</h2>}
        <button type="button" className="cl-library__close" aria-label={L.close} title={L.close} onClick={() => props.onSelect(undefined)}><Icon name="close" /></button>
      </header>
      <p className="cl-library__facts">{[...facts, ...(item.size === undefined ? [] : [sizeOf(item.size)])].join(" · ")}</p>
      {leaving !== undefined && (
        <div className="cl-library__leaving" role="alertdialog" aria-label={L.unsaved(item.name)}>
          <p className="cl-library__say">{L.unsaved(item.name)}</p>
          <div className="cl-library__acts">
            <button type="button" className="cl-library__act" autoFocus onClick={leaving.onStay}>{L.stay}</button>
            <button type="button" className="cl-library__act" onClick={leaving.onLeave}>{L.leave}</button>
          </div>
        </div>
      )}
      {!fresh && <div className="cl-library__acts">
        {item.session !== undefined && <button type="button" className="cl-library__act" data-first="" onClick={() => props.onSession(item.session!)}>{L.session}</button>}
        {item.own?.path !== undefined && props.onStart !== undefined && <button type="button" className="cl-library__act" data-first="" onClick={() => props.onStart!(item)}>{L.start}</button>}
        {item.off !== true && <button type="button" className="cl-library__act" onClick={() => props.onOpen("open")}>{item.kind === "page" ? L.openPage : L.open}</button>}
        {item.off !== true && <button type="button" className="cl-library__act" onClick={() => props.onOpen("reveal")}>{L.reveal}</button>}
        {item.off !== true && props.source !== undefined && <button type="button" className="cl-library__act" aria-pressed={props.source.on} onClick={() => props.source!.onChange(!props.source!.on)}>{L.source}</button>}
      </div>}
      {props.problem !== undefined && <p className="cl-library__say" role="alert">{props.problem}</p>}
      <div className="cl-library__body"><Body item={item} shown={props.shown} viewer={props.viewer} /></div>
    </aside>
  );
}

export function Library(props: LibraryProps) {
  const { items, selected } = props;
  const field = useRef<HTMLInputElement>(null);
  const create = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(props.menuOpen === true);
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
    const find = (e: globalThis.KeyboardEvent) => { if (e.key.toLowerCase() !== "f" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.defaultPrevented) return; e.preventDefault(); field.current?.select(); field.current?.focus(); };
    document.addEventListener("keydown", find);
    return () => document.removeEventListener("keydown", find);
  }, []);
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && selected !== undefined) { e.preventDefault(); props.onSelect(undefined); } };
  return (
    <div className="cl-library" data-beside={selected !== undefined || undefined} onKeyDown={onKey}>
      <div className="cl-library__page">
        <div className="cl-library__column">
          <header className="cl-library__head">
            <h1 className="cl-library__title">{L.title}</h1>
            <label className="cl-library__search">
              <Icon name="search" />
              <input ref={field} className="cl-library__field" type="search" aria-label={L.search} placeholder={L.search} value={props.query} onChange={(e) => props.onQuery(e.target.value)} />
            </label>
            {props.news !== undefined && props.news.length > 0 && (
              <span className="cl-library__new">
                <button ref={create} type="button" className="cl-library__act" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)}><Icon name="plus" />{L.create}</button>
                {menu && <div className="cl-library__menu"><ChoiceMenu label={L.create} side="end" place="below" opener={create} onClose={() => setMenu(false)} sections={[{ items: props.news.map((n) => ({ id: n.id, label: n.title, action: true, onPick: () => { setMenu(false); props.onNew?.(n.id); } })) }]} /></div>}
              </span>
            )}
          </header>
          <div className="cl-library__bar">
            <div className="cl-library__filters" role="group" aria-label={L.filters}>
              {FILTERS.map((f) => <button key={f} type="button" className="cl-library__filter" aria-pressed={props.filter === f} onClick={() => props.onFilter(f)}>{L.filter[f]}</button>)}
            </div>
            <div className="cl-library__looks" role="group" aria-label={L.look}>
              {(["grid", "list"] as const).map((l) => <button key={l} type="button" className="cl-library__look" aria-pressed={props.look === l} aria-label={L[l]} title={L[l]} onClick={() => props.onLook(l)}><Icon name={l === "grid" ? "grid" : "list"} /></button>)}
            </div>
          </div>
          {items.length === 0 ? (
            <p className="cl-library__empty" role="status">{props.loading ? L.loading : props.query.trim() !== "" || props.filter !== "all" ? L.noMatch : L.none}</p>
          ) : (
            <ul className="cl-library__files" data-look={props.look} aria-label={L.files}>
              {items.map((i) => <File key={i.id} item={i} look={props.look} on={selected?.id === i.id} props={props} />)}
            </ul>
          )}
          {props.more && <div className="cl-library__end" ref={end}><button type="button" className="cl-library__act" onClick={props.onMore}>{L.more}</button></div>}
        </div>
      </div>
      {selected !== undefined && <Beside item={selected} props={props} />}
    </div>
  );
}
