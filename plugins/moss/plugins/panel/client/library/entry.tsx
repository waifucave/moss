import { windowText } from "../window-text";
// The library on the runtime: `main` keyed `library`. The list, the previews and the file shown are the engine's (`library.*`); it
// answers at once from memory and says when it is still looking (`asking`), so the page asks again until it isn't.
// `LibraryFiles` is the page itself, for MOSS Code's layer and for the bots' own window alike: each gives it its host.
import { saidWords, errorWords, AppView, Spot, useCore, useKept, useSpotEntries } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { fieldText } from "./local";
import { Library } from "./Library";
import { L } from "./strings";
import type { LibraryFilter, LibraryFrom, LibraryItem, LibraryKind, LibraryLook, LibraryPreview, LibraryShown, LibrarySort } from "./types";

export interface LibraryEntryProps {
  route?: string;
  /** `item`: the file to show at once (the search window's way in). */
  params?: { item?: string };
  navigate?: (to: { route: string; params: Record<string, string> }) => void;
  now?: number;
  /** Only what this session made, in its side panel: with nothing of the page around it. */
  session?: string;
}
/** A viewer or an editor as the page looks at it: what it opens, in its fields. */
export interface LibraryPart { ref: string; fields: Record<string, unknown> }
/** What the page stands in. */
export interface LibraryHost {
  /** The engine's calls (`library.*`); undefined until there is a connection. */
  core?: { call(method: string, params?: unknown): Promise<any> };
  viewers: readonly LibraryPart[];
  editors: readonly LibraryPart[];
  /** A host with persistent file tabs can keep an editor alive when this page closes. */
  openEditor?(name: string, item?: LibraryItem): void;
  /** Draws one of those. */
  part(name: "file.view" | "file.edit", ref: string, props: Record<string, unknown>, more?: { fill?: true; key?: string }): ReactNode;
  /** An HTML page as it looks, apart from the window; without it its source shows. */
  page?(item: LibraryItem): ReactNode;
  /** The bots' window takes pictures as data. Both windows play video and sound from object URLs. */
  asData?: true;
  whose?: readonly LibraryFrom[];
  bots?: readonly { id: string; name: string }[];
  none?: string;
  /** Goes to a session; a sentence for the person when that couldn't be done. */
  onSession(id: string): void | Promise<string | undefined>;
  onBot?(id: string): void;
  onPlugins?(): void;
  onStart?(item: LibraryItem): void;
  /** What makes a file of the list one to drag out of the window, where the app hands files on. */
  drag?(item: LibraryItem): HTMLAttributes<HTMLElement>;
}
interface Page { items: LibraryItem[]; more: boolean; cursor?: string; asking: boolean }

const PAGE = 60;
/** How soon it asks again: while the engine is still looking, and otherwise for what is made while the page is open. */
export const AGAIN = { asking: 1_000, open: 10_000 };
const kindsOf = (f: LibraryFilter): LibraryKind[] | undefined => (f === "all" ? undefined : f === "other" ? ["sound", "file"] : [f]);

const extOf = (name: string): string => (name.lastIndexOf(".") <= 0 ? "" : name.slice(name.lastIndexOf(".") + 1).toLowerCase());
/** What New makes, in this order; what isn't named comes after. */
const MAKES = ["docx", "pptx", "xlsx", "figcraft", "svg", "whiteboard", "datapage"];
const placeOf = (makes: string): number => (MAKES.includes(makes) ? MAKES.indexOf(makes) : MAKES.length);
const MADE_KIND: Record<string, LibraryKind> = { docx: "document", xlsx: "sheet", pptx: "slides", svg: "picture" };
/** A script, style, picture or frame of the page's from an address on the internet. */
const PARTS_AWAY = /<(?:script|link|img|iframe|video|audio|source)\b[^>]*\s(?:src|href)\s*=\s*["']?(?:https?:)?\/\/|@import\s+(?:url\()?["']?https?:/i;

const asPicture = (b: Blob): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b); });

const PREVIEWS_KEPT = 400;
const previews = new Map<string, Promise<LibraryPreview>>();
/** The files renamed in this window, by the id they had: another page may still ask for one by it. */
const movedTo = new Map<string, string>();

export function LibraryEntry({ props }: { props: LibraryEntryProps }) {
  const core = useCore();
  const { entries: viewers } = useSpotEntries("file.view");
  const { entries: editors } = useSpotEntries("file.edit");
  return <LibraryFiles {...props} host={{
    ...(core === undefined ? {} : { core }), viewers, editors,
    part: (name, ref, given, more) => <Spot key={more?.key} name={name} entry={ref} props={given} {...(more?.fill === undefined ? {} : { fill: true })} />,
    page: (item) => <AppView key={`${item.id} ${item.at}`} fill className="cl-library__made" call={{ session: item.session ?? "library", callId: `page:${item.at}:${item.id}` }} fallback={<p className="cl-library__say" role="alert">{L.noPage}</p>} />,
    onSession: (id) => props.navigate?.({ route: "agent", params: { session: id } }),
    onPlugins: () => props.navigate?.({ route: "plugins", params: { tab: "find" } }),
    onStart: (i) => props.navigate?.({ route: "new", params: { library: i.name } }),
  }} />;
}

export function LibraryFiles({ host, ...props }: Pick<LibraryEntryProps, "params" | "now" | "session"> & { host: LibraryHost }) {
  const { core, viewers, editors } = host;
  const made = props.session;
  // (What the panel is set to is its own, beside the page's.)
  const keptAt = made === undefined ? "library" : "library.made";
  const [query, setQuery] = useKept<string>(`${keptAt}.query`, "");
  const [filter, setFilter] = useKept<LibraryFilter>(`${keptAt}.filter`, "all");
  const [from, setFrom] = useKept<LibraryFrom>(`${keptAt}.from`, "all");
  const [bot, setBot] = useKept<string | null>(`${keptAt}.bot`, null);
  const [sort, setSort] = useKept<LibrarySort>(`${keptAt}.sort`, "newest");
  const [look, setLook] = useKept<LibraryLook>(`${keptAt}.look`, "grid");
  const [page, setPage] = useState<{ of: string; items: LibraryItem[]; more: boolean; cursor?: string; asking: boolean } | undefined>(undefined);
  const [editingId, setEditingId] = useState<string>();
  const [selected, setSelected] = useState<LibraryItem | undefined>(undefined);
  const [shown, setShown] = useState<{ id: string; is: LibraryShown } | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [source, setSource] = useState(false);
  /** The piece a viewer asked for last. */
  const [piece, setPiece] = useState<{ id: string; ask: number; at: number; dataBase64: string; next?: number } | undefined>(undefined);
  /** A new file: `item` as the page shows it until the list has it, `placed` once it was given its place. */
  const [draft, setDraft] = useState<{ key: string; item: LibraryItem; entry: string; extension: string; name: string; placed?: true } | undefined>(undefined);
  /** What was renamed here, by the id it had, for as long as the engine's list still has it under that. */
  const [renamed, setRenamed] = useState<ReadonlyMap<string, LibraryItem>>(() => new Map());
  /** Where the editor's first save goes, by its question. */
  const [place, setPlace] = useState<{ ask: number; path?: string; name?: string } | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | undefined>(undefined);
  /** "Leave" was pressed over changes: the editor lets its copy of them go first. */
  const [going, setGoing] = useState(false);
  const copied = useRef(false);
  const [saved, setSaved] = useState(0);
  /** Deleted from the library here: out of the list at once, also while the list still has it from before. */
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const [space, setSpace] = useState<{ bytes: number; on: string } | undefined>(undefined);
  /** The file the page asks about before it is deleted; `busy`: it is being deleted. */
  const [deleting, setDeleting] = useState<{ id: string; busy?: true } | undefined>(undefined);
  /** Save, pressed in the question before leaving: its number while the editor saves. */
  const [saving, setSaving] = useState<number | undefined>(undefined);
  const [save, setSave] = useState<number | undefined>(undefined);
  /** Goes on at once, or after the person says so when the file edited here has changes that aren't saved. */
  const leave = (go: () => void) => { const then = () => { setLeaving(undefined); setEditingId(undefined); setGoing(false); setDirty(false); setPlace(undefined); setDraft(undefined); setSave(undefined); setSaving(undefined); go(); }; if (dirty) setLeaving(() => then); else then(); };
  // (An editor that says nothing is left all the same.)
  useEffect(() => { if (!going) return; const t = setTimeout(() => leaving?.(), 1_000); return () => clearTimeout(t); }, [going]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = query.trim();
  const ask = useMemo(() => ({ ...(made === undefined ? {} : { session: made }), ...(words === "" ? {} : { query: words.slice(0, 200) }), ...(kindsOf(filter) === undefined ? {} : { kinds: kindsOf(filter) }), ...(from === "all" ? {} : from === "sessions" || from === "own" ? { from } : { by: from.slice(3) }), ...(bot === null ? {} : { bot }), ...(sort === "newest" ? {} : { sort }) }), [made, words, filter, from, bot, sort]);
  const of = JSON.stringify(ask);

  // The first files, asked again while the page is open; what was scrolled to stays under them.
  // Send the asynchronous read as soon as the page mounts, before painting its frame.
  useLayoutEffect(() => {
    if (core === undefined) return;
    let live = true, timer: ReturnType<typeof setTimeout> | undefined;
    let emptyWait = 50;
    const read = () => {
      const again = (ms: number) => { if (live) timer = setTimeout(read, ms); };
      if (document.hidden) return again(AGAIN.open);
      (core.call("library.list", { ...ask, limit: PAGE }) as Promise<Page>).then((p) => {
        if (!live) return;
        setPage((was) => {
          if (was === undefined || was.of !== of || was.items.length <= PAGE || !p.more) return { of, ...p };
          // What follows, under them, the last one both know.
          const first = new Set(p.items.map((i) => i.id)), known = new Map(was.items.map((i, n) => [i.id, n])), end = p.items.findLast((i) => known.has(i.id));
          return { ...was, asking: p.asking, items: [...p.items, ...was.items.slice(end === undefined ? PAGE : known.get(end.id)! + 1).filter((i) => !first.has(i.id))] };
        });
        // The first local files can arrive long before the rest of the library.
        if (p.asking && !p.items.length) {
          again(Math.min(emptyWait, AGAIN.asking));
          emptyWait *= 2;
        } else again(p.asking ? AGAIN.asking : AGAIN.open);
      }, () => { if (live) setPage((was) => was ?? { of, items: [], more: false, asking: false }); again(AGAIN.open); });
    };
    read();
    return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
  }, [core, of, saved]);

  // Asked with the list: when it opens, after a change, and now and then. An engine that keeps no files says nothing.
  useEffect(() => {
    if (core === undefined || made !== undefined) return;
    let live = true;
    const read = () => { if (!document.hidden) (core.call("library.space", {}) as Promise<{ bytes: number; on: string; away?: true }>).then((s) => {
      // (While that environment is off the answer counts only what lies here: what it said last stands.)
      if (live && s.away !== true) setSpace({ bytes: s.bytes, on: s.on });
    }, () => undefined); };
    read();
    const timer = setInterval(read, 3 * AGAIN.open);
    return () => { live = false; clearInterval(timer); };
  }, [core, saved, made]);

  const reading = useRef<string | undefined>(undefined);
  const onMore = () => {
    if (core === undefined || page?.cursor === undefined || !page.more || reading.current === page.cursor) return;
    const { cursor } = page;
    reading.current = cursor;
    (core.call("library.list", { ...ask, limit: PAGE, cursor }) as Promise<Page>).then((p) => setPage((was) => {
      if (was === undefined || was.of !== of) return was;
      const have = new Set(was.items.map((i) => i.id));
      return { of, items: [...was.items, ...p.items.filter((i) => !have.has(i.id))], more: p.more, asking: p.asking, ...(p.cursor === undefined ? {} : { cursor: p.cursor }) };
    }), () => undefined).finally(() => { if (reading.current === cursor) reading.current = undefined; });
  };

  const preview = useCallback((item: LibraryItem): Promise<LibraryPreview> => {
    const key = `${item.id} ${item.at}`;
    let p = previews.get(key);
    if (p === undefined) {
      p = core === undefined ? Promise.resolve({}) : (core.call("library.preview", { id: item.id }) as Promise<LibraryPreview>);
      previews.set(key, p);
      p.catch(() => previews.delete(key));
      if (previews.size > PREVIEWS_KEPT) previews.delete(previews.keys().next().value!);
    }
    return p;
  }, [core]);

  /** The text of a file on its card, drawn by the viewer that reads its kind. */
  const draw = useCallback((item: LibraryItem, text: string) => {
    const e = viewers.find((v) => v.fields.text === true && Array.isArray(v.fields.extensions) && v.fields.extensions.includes(extOf(item.name)));
    return e === undefined ? undefined : host.part("file.view", e.ref, { id: item.id, name: item.name, extension: extOf(item.name), text, small: true });
  }, [viewers]);

  // The file another page asked for.
  const wanted = props.params?.item;
  useEffect(() => {
    if (core === undefined || wanted === undefined) return;
    let live = true;
    setProblem(undefined);
    let timer: ReturnType<typeof setTimeout>;
    const session = /^[so]\.([A-Za-z0-9_-]+)\./.exec(wanted)?.[1];
    const find = (id: string, cursor?: string): Promise<void> => (core.call("library.list", { ...(session === undefined ? {} : { session }), limit: 100, ...(cursor === undefined ? {} : { cursor }) }) as Promise<Page>).then((p) => {
      const it = p.items.find((i) => i.id === id), now = movedTo.get(id);
      if (!live) return;
      if (it !== undefined) setSelected(it);
      else if (p.more && p.cursor !== undefined) return find(id, p.cursor);
      else if (now !== undefined && id === wanted && now !== id) return find(now);
      else if (p.asking) timer = setTimeout(look, AGAIN.asking);
      else setProblem(windowText("moss.panel.library.gone"));
    });
    const look = () => { void find(wanted).catch(e => { if (live) setProblem(errorWords(e) || L.failed); }); };
    look();
    return () => { live = false; clearTimeout(timer); };
  }, [core, wanted]);

  const extension = selected === undefined ? "" : extOf(selected.name);
  const opens = (e: { fields: Record<string, unknown> }) => Array.isArray(e.fields.extensions) && e.fields.extensions.includes(extension);
  // Ordinary media and data imports have a plain preview. Opening one
  // must not start a project or convert the file until Edit is pressed.
  const plain = /^(svg|png|jpg|jpeg|webp|gif|bmp|tif|tiff|tga|mp4|m4v|mov|mkv|webm|avi|wav|mp3|m4a|aac|flac|ogg|aif|aiff|csv|json|db|sqlite|sqlite3|fcproj|ecproj)$/.test(extension);
  const available = host.openEditor || selected?.own?.path === undefined ? undefined : editors.find(opens)?.ref;
  const editor = plain && editingId !== selected?.id ? undefined : available;
  const at = selected === undefined || selected.off === true || editor !== undefined ? undefined : `${selected.id} ${selected.at}`;
  /** A viewer that reads the file's text (Markdown's), and one that takes its bytes. */
  const reads = viewers.find((e) => opens(e) && e.fields.text === true);
  const viewer = plain ? undefined : viewers.find((e) => opens(e) && e.fields.text !== true)?.ref;
  useEffect(() => { setProblem(undefined); setSource(false); setPiece(undefined); setShown(undefined); setDeleting(undefined); }, [at, selected?.id]);
  /** A viewer's next piece (`file.view`): only of the file picked now. */
  const newest = useRef(at);
  newest.current = at;
  const onNeed = useCallback((of: string, ask: number, from: number) => {
    if (core === undefined || of !== newest.current || selected === undefined) return;
    if (from < 0) return setPiece(undefined);
    (core.call("library.read", { id: selected.id, whole: true, offset: from }) as Promise<{ dataBase64?: string; next?: number; why?: string }>).then((r) => {
      if (newest.current !== of) return;
      if (r.dataBase64 === undefined) setShown({ id: selected.id, is: { why: r.why === undefined ? L.failed : saidWords(r.why) } });
      else setPiece({ id: of, ask, at: from, dataBase64: r.dataBase64, ...(r.next === undefined ? {} : { next: r.next }) });
    }, () => { if (newest.current === of) setShown({ id: selected.id, is: { why: L.failed } }); });
  }, [core, at]);
  useEffect(() => {
    if (core === undefined || at === undefined || (viewer !== undefined && reads === undefined)) return;
    const id = selected!.id;
    let live = true, url: string | undefined;
    interface Piece { text?: string; cut?: true; dataBase64?: string; mediaType?: string; next?: number; why?: string }
    const bytes: Uint8Array<ArrayBuffer>[] = [];
    const read = (offset?: number): Promise<Piece> => (core.call("library.read", { id, ...(offset === undefined ? {} : { offset }) }) as Promise<Piece>).then((r) => {
      if (r.dataBase64 !== undefined) bytes.push(Uint8Array.from(atob(r.dataBase64), (c) => c.charCodeAt(0)));
      return live && r.next !== undefined ? read(r.next) : r;
    });
    read().then((r) => {
      if (!live) return;
      if (bytes.length > 0 && host.asData === true && r.mediaType?.startsWith("image/")) {
        asPicture(new Blob(bytes, { type: r.mediaType })).then((data) => { if (live) setShown({ id, is: { url: data, mediaType: r.mediaType! } }); }, () => { if (live) setShown({ id, is: { why: L.failed } }); });
        return;
      }
      if (bytes.length > 0 && r.mediaType !== undefined) url = URL.createObjectURL(new Blob(bytes, { type: r.mediaType }));
      setShown({ id, is: { ...(r.text === undefined ? {} : { text: r.text, ...(selected!.kind === "page" && PARTS_AWAY.test(r.text) ? { partsAway: true } : {}) }), ...(r.cut === undefined ? {} : { cut: true }), ...(url === undefined ? {} : { url, mediaType: r.mediaType! }), ...(r.why === undefined ? {} : { why: r.why }) } });
    }, () => live && setShown({ id, is: { why: L.failed } }));
    return () => { live = false; if (url !== undefined) URL.revokeObjectURL(url); };
  }, [core, at, viewer]);

  const mine = page?.of === of ? page : undefined;
  const renamedItems = useMemo(() => {
    const items = mine?.items ?? [];
    if (renamed.size === 0) return items;
    const there = new Set(items.map((i) => i.id));
    return items.flatMap((i) => { const to = renamed.get(i.id); return to === undefined ? [i] : there.has(to.id) ? [] : [to]; });
  }, [mine?.items, renamed]);
  // What is listed of it now, so an environment that came back is seen.
  const now = selected === undefined ? undefined : renamedItems.find((i) => i.id === selected.id) ?? selected;
  useEffect(() => { if (now !== undefined && selected !== undefined && (now.off !== selected.off || now.at !== selected.at)) setSelected(now); }, [now?.off, now?.at]);
  const edited = draft !== undefined ? { id: draft.key, entry: draft.entry, extension: draft.extension } : editor !== undefined && now !== undefined && now.off !== true ? { id: now.id, entry: editor, extension, path: now.own!.path! } : undefined;
  const onPlace = (_id: string, ask: number, ext: string) => {
    // A file of the list asks too, once its own place is empty: it is a new one from then on, under the key that its editor has.
    const of = draft ?? (edited !== undefined && beside !== undefined ? { key: edited.id, entry: edited.entry, extension: edited.extension, name: beside.name, item: beside } : undefined);
    if (core === undefined || of === undefined) return setPlace({ ask });
    setProblem(undefined);
    (core.call("library.place", { name: of.name.trim() === "" ? of.item.name : of.name, extension: ext }) as Promise<{ id: string; name: string; path: string; folder: string }>).then((r) => {
      // The name is this new file's now, whatever had it before.
      movedTo.delete(r.id);
      setRenamed((m) => { if (!m.has(r.id)) return m; const next = new Map(m); next.delete(r.id); return next; });
      setPlace({ ask, path: r.path, name: r.name });
      setDraft((d) => (d === undefined && draft !== undefined ? d : { ...(d ?? of), placed: true, name: r.name, item: { ...(d ?? of).item, id: r.id, name: r.name, own: { folder: r.folder, path: r.path } } }));
      if (draft === undefined) setSelected(undefined);
    }, (err: unknown) => { setPlace({ ask }); setProblem(err instanceof Error && err.message !== "" ? errorWords(err) : L.failed); });
  };
  /** The file edited here has another name: the page, its list and what is opened later go by that. Its editor stays the one it is, under the
   *  key it has, with what isn't saved in it. */
  const onRenamed = (_id: string, path: string) => {
    const was = beside;
    if (edited === undefined || was?.own === undefined) return;
    const name = path.slice(path.lastIndexOf("/") + 1), item: LibraryItem = { ...was, id: was.id.slice(0, was.id.length - was.name.length) + name, name, own: { ...was.own, path } };
    setProblem(undefined);
    setDraft({ key: edited.id, entry: edited.entry, extension: edited.extension, name, placed: true, item });
    // Where the editor finds it when it has to start again.
    setPlace({ ask: 0, path, name });
    setSelected(undefined);
    movedTo.delete(item.id);
    movedTo.set(was.id, item.id);
    for (const [from, to] of movedTo) if (to === was.id) movedTo.set(from, item.id);
    setRenamed((r) => { const next = new Map([...r].map(([from, to]) => [from, to.id === was.id ? item : to] as const)); next.set(was.id, item); next.delete(item.id); return next; });
    setSaved((n) => n + 1);
  };
  // A session's own file stays listed without what the library kept of it; one that was only there goes.
  const shownItems = useMemo(() => renamedItems.flatMap((i) => (gone.size === 0 || i.kept === undefined || !i.kept.files.every((f) => gone.has(f)) ? [i] : i.id.startsWith("k.") ? [] : [(({ kept: _kept, ...own }) => own)(i)])), [renamedItems, gone]);
  const listed = draft?.placed === true ? renamedItems.find((i) => i.id === draft.item.id) : undefined;
  const beside = draft === undefined ? now : listed ?? draft.item;
  const view = edited !== undefined ? host.part("file.edit", edited.entry, { id: edited.id, extension: edited.extension, ...("path" in edited ? { path: edited.path } : {}), ...(place === undefined ? {} : { place }), ...(save === undefined ? {} : { save }), ...(going ? { closing: true } : {}), onPlace, onRenamed, onState: (_id: string, s: { dirty: boolean; saved?: number; kept?: boolean | "older" }) => {
    // (What a save came to says nothing of the copy.)
    if (s.saved === undefined || !s.dirty) copied.current = s.kept !== undefined;
    setDirty(s.dirty);
    if (going && !s.dirty) return leaving?.();
    if (!s.dirty) setSaved((n) => n + 1);
    if (s.saved === undefined || s.saved !== saving) return;
    setSaving(undefined);
    if (!s.dirty) leaving?.();
  } }, { fill: true, key: edited.id })
    : now === undefined || now.off === true || at === undefined ? undefined
    : reads !== undefined ? (source || shown?.id !== now.id || shown.is.text === undefined ? undefined : host.part("file.view", reads.ref, { id: at, name: now.name, extension, text: shown.is.text }))
    : viewer !== undefined ? host.part("file.view", viewer, { id: at, name: now.name, extension, onNeed, ...(piece === undefined || piece.id !== at ? {} : { piece }) }, { fill: true })
      : now.kind === "page" && !source && host.page !== undefined ? host.page(now) : undefined;
  return (
    <Library
      {...(made === undefined ? {} : { made: true })}
      {...(view === undefined ? {} : { viewer: view })} {...((now?.kind === "page" && host.page !== undefined) || (reads !== undefined && shown?.is.text !== undefined) ? { source: { on: source, onChange: setSource } } : {})}
      items={shownItems} loading={mine === undefined || (mine.items.length === 0 && mine.asking)} more={mine?.more ?? false} onMore={onMore}
      draw={draw} query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} from={from} onFrom={setFrom} {...(host.whose === undefined ? {} : { whose: host.whose })} {...(host.none === undefined ? {} : { none: host.none })} {...(host.onBot === undefined ? {} : { onBot: (id: string) => leave(() => host.onBot!(id)) })}
      {...(host.bots === undefined ? {} : { bots: { all: host.bots, ...(bot === null ? {} : { on: bot }), onPick: (id: string | undefined) => setBot(id ?? null) } })} sort={sort} onSort={setSort} look={look} onLook={setLook} preview={preview}
      {...(beside === undefined ? {} : { selected: beside })} {...(shown !== undefined && draft === undefined && shown.id === now?.id ? { shown: shown.is } : {})}
      news={editors.flatMap((e) => { const title = fieldText(e.fields.title); return typeof e.fields.makes === "string" && title !== undefined ? [{ id: e.ref, title, makes: e.fields.makes }] : []; }).sort((a, b) => placeOf(a.makes) - placeOf(b.makes))}
      onNew={(entry) => leave(() => {
        const e = editors.find((x) => x.ref === entry), ext = String(e?.fields.makes ?? "");
        if (host.openEditor && ext) return host.openEditor(L.untitledFile(fieldText(e?.fields.title) ?? "file") + "." + ext);
        setSelected(undefined); setProblem(undefined);
        setDraft({ key: `new-${Date.now()}`, entry, extension: ext, name: "", item: { id: "new", name: L.untitledFile(fieldText(e?.fields.title) ?? "file"), kind: MADE_KIND[ext] ?? "file", at: props.now ?? Date.now(), computer: "", own: { folder: "" } } });
      })}
      {...(available && !edited && selected && !selected.off ? { onEdit: () => setEditingId(selected.id) } : {})}
      {...(edited === undefined ? {} : { editing: { ...(draft === undefined || draft.placed === true ? {} : { name: draft.name }), onName: (name: string) => setDraft((d) => (d === undefined ? d : { ...d, name })) } })}
      {...(leaving === undefined ? {} : { leaving: { onStay: () => { setLeaving(undefined); setSaving(undefined); }, onLeave: () => (copied.current ? setGoing(true) : leaving()), onSave: () => { const n = (save ?? 0) + 1; setProblem(undefined); setSave(n); setSaving(n); }, saving: saving !== undefined } })}
      {...(space === undefined ? {} : { space })}
      onAskDelete={() => { if (beside !== undefined) { setProblem(undefined); setDeleting({ id: beside.id }); } }}
      {...(deleting === undefined || beside?.kept === undefined || deleting.id !== beside.id ? {} : { deleting: { onKeep: () => setDeleting(undefined), busy: deleting.busy === true, onDelete: () => {
        if (core === undefined) return;
        setDeleting({ id: beside.id, busy: true });
        (core.call as (m: string, p: unknown) => Promise<unknown>)("library.remove", { files: beside.kept!.files }).then(() => { setDeleting(undefined); setGone((was) => new Set([...was, ...beside.kept!.files])); setSelected((was) => (was?.id === beside.id ? undefined : was)); setSaved((n) => n + 1); }, (err: unknown) => { setDeleting(undefined); setProblem(err instanceof Error && err.message !== "" ? errorWords(err) : L.removeFailed); });
      } } })}
      {...(host.onPlugins === undefined ? {} : { onPlugins: () => leave(() => host.onPlugins!()) })}
      {...(host.onStart === undefined ? {} : { onStart: (item: LibraryItem) => leave(() => host.onStart!(item)) })} {...(host.drag === undefined ? {} : { drag: host.drag })}
      onSelect={(i) => { if (i === undefined || i.id !== beside?.id) leave(() => setSelected(i)); }}
      onOpen={(action) => {
        if (core === undefined || beside === undefined) return;
        if (host.openEditor && action === "open" && editors.some(opens)) return host.openEditor(beside.name, beside);
        setProblem(undefined);
        (core.call("library.open", { id: beside.id, action }) as Promise<{ name: string; exists?: boolean; why?: string }>).then((r) => { if (r.exists !== true) setProblem(r.why !== undefined ? saidWords(r.why) : windowText("moss.panel.named.missingFile", { name: r.name })); }, () => setProblem(L.failed));
      }}
      {...(problem === undefined ? {} : { problem })}
      onSession={(id) => leave(() => { setProblem(undefined); void Promise.resolve(host.onSession(id)).then((why) => { if (typeof why === "string") setProblem(why); }); })}
      now={props.now ?? Date.now()}
    />
  );
}
