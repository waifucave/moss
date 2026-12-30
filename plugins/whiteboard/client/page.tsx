// Files, the Library and a panel all edit the same document. Only the panel has a session channel.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { openChannel, useHoldAwake, usePluginApi, useTabTitle, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import type { Channel, FilesApi } from "@waifucave/moss-plugin-sdk";
import { EditPlace, type EditProps } from "../../../vendor/craft/edit";
import { KeptWork, keptNot } from "../../office/client/kept";
import { inWords } from "../../office/client/said";
import { keptBack, KeptOffer, PanelAsk } from "../../office/client/kept-offer";
import { FileView, type ViewProps } from "../../../vendor/craft/view";
import { QuietTop, type QuietItem } from "../../creative/client/quiet";
import { heldBy, readFromPage, writeFromPage } from "../../creative/client/large";
import { base, bytesOf, CHANNEL, decode, extension, why, type PageProps } from "../shared/files";
import { displayedError, L } from "../locales/words";

export interface Props extends PageProps { edit?: EditProps }
interface File { path: string; name: string; readOnly?: boolean; hash?: string }
interface State<T> { value: T; saved: T; file?: File; past: T[]; future: T[]; version: number; fit: number }
interface Format<T> {
  ext: string; title: string; untitled: string; empty(): T; parse(v: unknown): T;
  fromSource?(path: string, bytes: Uint8Array): Promise<T>;
}
export function usePage<T>(format: Format<T>, props: Props) {
  const api = usePluginApi();
  const dark = useTokens().appearance === "dark";
  const { ext, title, untitled, parse } = format;
  const [state, set] = useState<State<T>>(() => {
    const value = format.empty();
    return { value, saved: value, past: [], future: [], version: 0, fit: 0 };
  });
  const latest = useRef(state);
  const channel = useRef<Channel | undefined>(undefined);
  const [note, say] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState<string>();
  const working = useRef(false);
  const edit = useRef(props.edit);
  edit.current = props.edit;
  const place = useMemo(() => props.edit && new EditPlace(() => edit.current!, () => false), [props.edit?.id]);
  useEffect(() => place?.given(props.edit?.place), [place, props.edit?.place]);
  useEffect(() => () => place?.end(), [place]);
  useEffect(() => { if (state.file) place?.file(state.file.path, state.file.hash); }, [place, state.file]);
  const dirty = state.value !== state.saved;
  const name = state.file?.name ?? untitled;
  useTabTitle(name);
  const publishing = useRef<(next: State<T>) => void>(() => {});
  const [, drawn] = useState(0);
  // A copy of what isn't saved (plugins/office/client/kept.ts).
  const work = useMemo(() => new KeptWork({
    app: ext, doc: document,
    unsaved: () => latest.current.value !== latest.current.saved,
    empty: () => !edit.current?.path && !edit.current?.place?.path && !latest.current.file && latest.current.value === latest.current.saved && !working.current,
    ready: () => !working.current,
    async take() {
      const { value, saved, file } = latest.current;
      if (value === saved) return undefined;
      return { name: file?.name ?? untitled + "." + ext, ...(file ? { file: file.path, was: file.hash, target: file } : {}), bytes: bytesOf(value), tookMs: 0 };
    },
    async restore(copy) {
      if (latest.current.value !== latest.current.saved) return L.finish;
      publishing.current({ value: parse(decode(copy.bytes)), saved: format.empty(), past: [], future: [], file: copy.target as File | undefined, fit: latest.current.fit + 1, version: latest.current.version + 1 });
      return undefined;
    },
    ask: (m, bytes) => channel.current ? channel.current.request(m, bytes) : Promise.reject(new Error("no channel")),
    changed: () => drawn(n => n + 1),
    large: () => say({ text: inWords(keptNot(latest.current.file?.name ?? untitled + "." + ext)) }),
  }), [props.edit?.id]);
  useEffect(() => () => work.dispose(), [work]);
  work.place(props.edit ? undefined : props.tab ?? [props.session, props.documentId ?? ext].join("/"), !!props.edit || props.privateChat === false);
  const [away, putAway] = useState(false);
  const closing = props.closing || props.edit?.closing;
  useEffect(() => { if (closing) void work.forget().then(() => { putAway(true); const p = edit.current; p?.onState?.(p.id, { dirty: false }); }); }, [closing]);
  const [failed, fails] = useState<string>();
  /** The name of the document's file, once a save found that it isn't there any more. */
  const [gone, setGone] = useState<string>();
  const holds = dirty && !away;
  useHoldAwake(holds, { kept: work.kept });
  useEffect(() => { const p = edit.current; p?.onState?.(p.id, { dirty: holds, ...(holds && work.kept ? { kept: work.kept } : {}) }); }, [holds, work.kept]);
  const files = (): FilesApi => {
    if (!api.files) throw new Error(L.files);
    return api.files;
  };
  const publish = publishing.current = (next: State<T>) => {
    latest.current = next;
    set(next);
    work.touched();
    work.look();
  };
  const commit = (value: T, fit = false) => {
    const s = latest.current;
    if (s.value === value) return;
    publish({ ...s, past: [...s.past.slice(-79), s.value], future: [], value, version: s.version + 1, fit: s.fit + Number(fit) });
    say(undefined);
  };
  const history = (redo: boolean) => {
    const s = latest.current;
    const take = redo ? s.future : s.past, other = redo ? s.past : s.future;
    const value = take.at(-1);
    if (!value) return;
    publish({ ...s, value, version: s.version + 1, [redo ? "future" : "past"]: take.slice(0, -1), [redo ? "past" : "future"]: [...other, s.value] });
    say(undefined);
  };
  const fail = (error: unknown) => say({ text: displayedError(why(error)), error: true });
  const run = async (label: string, work: () => Promise<boolean>) => {
    if (working.current) return false;
    working.current = true;
    setBusy(label); say(undefined);
    try { return await work(); }
    catch (e) { fail(e); return false; }
    finally { working.current = false; setBusy(undefined); }
  };
  const open = (file?: File) => run(L.opening, async () => {
    const s = latest.current;
    if (s.value !== s.saved) throw new Error(L.finish);
    setGone(undefined);
    const f = files();
    if (!file) {
      if (!f.pickOpen) throw new Error(L.picker);
      const pick = await f.pickOpen({ filters: [{ name: title, extensions: [ext] }] });
      if ("cancelled" in pick || !pick.grants[0]) return false;
      const g = pick.grants[0];
      file = { path: g.token, name: g.name, readOnly: g.access === "read" };
    }
    const bytes = await readFromPage(f, file.path);
    if (format.fromSource && extension(file.name) !== ext) {
      const value = await format.fromSource(file.path, bytes);
      if (latest.current !== s) throw new Error(L.finish);
      commit(value);
      return true;
    }
    const value = parse(decode(bytes));
    const hash = await heldBy(bytes);
    if (latest.current !== s) throw new Error(L.finish);
    publish({ value, saved: value, past: [], future: [], file: { ...file, hash }, fit: s.fit + 1, version: s.version + 1 });
    void work.opened(file.path);
    return true;
  });
  /** `as`: where the person says; `new`: as a new file, for one whose own is gone (in the library the page finds the place). */
  const save = (as: boolean | "new" = false) => run(L.busy, async () => {
    const s = latest.current;
    const f = files();
    let file = s.file;
    setGone(undefined);
    if (as === "new") place?.lost();
    const placed = place !== undefined && (!file || as === "new");
    if (as || !file || file.readOnly) {
      const picker = placed ? place!.api(api).files : f;
      if (!picker?.pickSave) throw new Error(L.picker);
      const pick = await picker.pickSave({ suggestedName: file?.name ?? untitled + "." + ext, filters: [{ name: title, extensions: [ext] }] });
      if ("cancelled" in pick || !pick.grants[0]) return false;
      const g = pick.grants[0];
      if (extension(g.name) !== ext) throw new Error(L.extension(ext));
      file = { name: g.name, path: g.token };
    }
    const bytes = bytesOf(s.value), hash = await heldBy(bytes);
    const target = file;
    let lost = false;
    await writeFromPage(f, target.path, bytes, undefined, async () => {
      if (placed && await f.stat(target.path)) throw new Error(L.changed);
      if (target.hash !== undefined && await heldBy(await readFromPage(f, target.path)) !== target.hash) throw new Error(L.changed);
    }).catch(async (e: unknown) => {
      if (target.hash === undefined || await f.stat(target.path).then((is) => is !== null, () => true)) throw e;
      lost = true;
    });
    if (lost) { setGone(target.name); return false; }
    place?.saved();
    publish({ ...latest.current, saved: s.value, file: { ...file, hash } });
    say({ text: L.saved });
    return latest.current.value === s.value;
  });
  useEffect(() => {
    const path = props.edit?.path ?? props.edit?.place?.path;
    if (path) void open({ path, name: base(path) });
  }, [props.edit?.id]);
  useEffect(() => {
    const n = props.edit?.save;
    if (n !== undefined) void save().then(ok => { const p = edit.current; p?.onState?.(p.id, { dirty: !ok, saved: n }); });
  }, [props.edit?.save]);

  const front = useRef(props.usedLast);
  front.current = props.usedLast;
  const tell = () => void channel.current?.send({ op: "front", front: front.current !== false }).catch(() => undefined);
  useEffect(tell, [props.usedLast]);
  useEffect(() => {
    let ended = false, timer: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        await api.host.call("hello", {});
        if (ended) return;
        const ch = await openChannel(api, CHANNEL, props.edit ? { aside: true } : { session: props.session, documentId: props.documentId, kind: ext });
        if (ended) { void ch.close(); return; }
        channel.current = ch;
        ch.on(async (msg, bytes, reply) => {
          const m = msg as { op: string; path: string; version: number };
          const s = latest.current;
          if (m.op === "open") await open({ path: m.path, name: base(m.path) });
          if (m.op === "read" && reply) await reply({ version: s.version }, bytesOf(s.value));
          if (m.op === "edit" && bytes && reply) {
            if (s.version !== m.version || working.current || work.offer) return reply.fail(L.changed);
            commit(parse(decode(bytes)), true);
            await reply({ ok: true });
          }
        });
        tell();
        void work.connected().then(at => { if (at !== undefined) say({ text: keptBack(at) }); });
        ch.onClose(() => { if (!ended) timer = setTimeout(connect, 2000); });
      } catch (e) { if (!ended && !props.edit) fail(e); }
    };
    void connect();
    return () => { ended = true; clearTimeout(timer); void channel.current?.close(); channel.current = undefined; };
  }, [api, ext, props.session, props.documentId, !!props.edit]);

  const top = (extra: QuietItem[] = []) => <QuietTop name={name} title={state.file?.path.startsWith("grant:") ? name : state.file?.path}
    ready={!busy} dirty={dirty} busy={busy} note={note}
    menu={[[...(!place ? [{ id: "open", label: L.open, run: () => open() }] : []),
      { id: "save", label: L.save, keys: "⌘ S", run: () => save() },
      ...(!place || props.edit?.onFile ? [{ id: "save-as", label: L.saveAs, run: () => save(true) }] : [])], extra]}
    undo={{ id: "undo", label: L.undo, run: () => history(false) }}
    redo={{ id: "redo", label: L.redo, run: () => history(true) }}
    main={{ id: "save", label: L.save, run: () => save() }}
    state={{ left: false, right: false, ink: dark ? "light" : "dark", redo: !!state.future.length }} />;
  const offer = <><KeptOffer offer={work.offer} why={failed} onKeep={() => void work.keep().then(fails)} onDiscard={() => { fails(undefined); work.discard(); }} />
    {gone !== undefined && !busy ? <PanelAsk text={L.gone(gone)} data={{ "data-whiteboard-gone": gone }} other={{ label: L.cancel, press: () => setGone(undefined) }} main={{ label: L.saveNew, press: () => void save("new") }} /> : null}</>;
  return { ...state, api, channel, offer, held: !holds ? undefined : work.state, top, name, files, dark, busy, commit, save, history, fail, say, run };
}

export function Open({ path, kind, title }: { path: string; kind: string; title: string }) {
  const api = usePluginApi();
  const [error, fail] = useState<string>();
  const press = async () => {
    try {
      if (!api.shell?.openPanel) throw new Error(L.picker);
      const documentId = crypto.randomUUID();
      await Promise.all([api.shell.openPanel(kind, { documentId }), api.host.call("open", { documentId, path })]);
    } catch (e) { fail(displayedError(why(e))); }
  };
  return <><button type="button" className="work-open" onClick={press}>{L.openIn(title)}</button>{error && <p role="alert">{error}</p>}</>;
}

export function Preview({ props, children, parse = decode }: { props: ViewProps; parse?: (bytes: Uint8Array) => unknown; children(value: unknown): ReactNode }) {
  const [content, set] = useState<ReactNode>();
  const view = useMemo(() => new FileView({
    status: "ready", dirty: false, onChange: () => () => {},
    async open(_, bytes) {
      try { set(children(parse(bytes))); }
      catch (e) { set(<p role="alert">{displayedError(why(e))}</p>); }
      return { opened: true };
    },
  }, () => {}), [props.id]);
  useEffect(() => () => view.end(), [view]);
  useEffect(() => view.give(props), [view, props]);
  return <div className="work-preview">{content}</div>;
}
