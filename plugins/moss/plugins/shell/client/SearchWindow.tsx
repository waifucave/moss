// The one search window (the look reference of 2026-12-22, 129 to 135): the person's sessions by title, project, folder, environment and what was said
// in them, their projects, the files the sessions made, the settings and what the window can do. Opened by the sidebar's Search and by ⌘K.
//
// It narrows on every key from what the window holds already (`find.ts`); the words said in sessions and the files come from the engine a moment
// later and join the list. The focus stays in the field: the arrows move the marked row, Return picks it, the left and right arrows at the
// field's ends change the kind, a slash in the empty field lists the filters, ⌥Return the row's own actions, Tab turns what is typed into a new
// session's first message, Escape goes one step back and closes.
//
// A press or Return runs what a row does at once, inside that press (what it asks of the engine needs it).
import { errorWords, saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { ChoiceMenu, type MenuItem, type WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { chatOf, oneOfEach, sharesPlace } from "@waifucave/moss-plugin-sdk/chat-versions";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { documentIcon, IconAction, IconClose, IconFindSession, IconGear, IconMore, IconProject, IconRoutine, returnSign } from "./icons";
import { fit, filtersOf, groupsOf, projectThings, sessionThings, TABS, tileStep, when, wordsOf, type Filter, type FoundKind, type SaidHit, type Thing } from "./find";
import { Preview, usePreviews } from "./preview";
import { onMac } from "./panel-keys";
import { S } from "./strings";

export interface SearchProps {
  sessions: readonly SessionView[];
  /** The session the window shows: of a chat with versions, that one stands for it. */
  shown?: string;
  /** The sessions that wait for the person, by what this window knows. */
  waits: ReadonlySet<string>;
  /** The environments that can't be reached now, and this one's name. */
  off: ReadonlySet<string>;
  here?: string;
  /** What the window can do, the most useful first, and the settings. */
  actions: readonly WindowAction[];
  /** A read of the engine; undefined with none. */
  ask?: (method: string, params: unknown) => Promise<unknown>;
  /** `seq`: at this message, when its words were found. */
  onSession(id: string, seq?: number): void;
  /** A session of the previous app, in the Archive. */
  onOld(id: string, title?: string): void;
  /** A file on its page beside the others; without one there are no files here. */
  onFile?: (id: string) => void;
  /** The page of what runs on a schedule; without one there is nothing scheduled here. */
  onRoutines?: () => void;
  /** A file in the person's own app, or in its folder. Inside the press; why it couldn't stands in the window. */
  onFileOpen?: (id: string, how: "open" | "reveal") => Promise<unknown>;
  /** A session to a window of its own; pinned, put away, taken back. */
  onWindow?: (id: string) => void;
  onOrganize?: (id: string, edit: { pinned: boolean } | { archived: boolean }) => Promise<unknown>;
  /** The box a new session is started from, with these words in it: Tab turns the window into it. */
  compose?: (words: string, onWords: (words: string) => void) => ReactNode;
  onClose(): void;
  /** The kind it opens on. */
  kind?: FoundKind;
  /** It opens as the box for a message. */
  composing?: boolean;
  /** It lies over the whole window, so there is room beside it. */
  beside?: boolean;
}

interface Item extends Thing { icon: ReactNode; side?: string; waits?: true; off?: true; more?: MenuItem[]; file?: string; run(): void }
interface Library { id: string; name: string; at: number; /** What made it; without one it is the person's own, made in the library. */ session?: string; title?: string; /** What made it is a chat. */ chat?: true; computer: string; project?: { name: string }; /** The bot it is of. */ bot?: { name: string }; off?: true }

/** What of a coding routine is shown here. */
interface Routine { id: string; name: string; computer: string; state: string; offline?: true; needsYou?: true; running?: string }

/** How long after a key the engine is asked, and how long until the same is asked again while it still reads. Seams for the tests. */
export const PACE = { typedMs: 35, againMs: 120 };
const RUNS: ReadonlySet<string> = new Set(["starting", "prompting", "cancelling"]);
const COLUMNS = 4;

/** An answer of the engine for the words typed: asked a moment after the last key, and again while it says there is more to come. An older answer stays
 *  while the words only grow, so the list doesn't blink. */
function useAnswer<T extends { more?: boolean }>(query: string, least: number, ask: ((query: string) => Promise<T>) | undefined): T | undefined {
  const [got, setGot] = useState<{ query: string; answer: T }>();
  const latest = useRef(ask);
  latest.current = ask;
  const can = ask !== undefined && query.length >= least;
  useEffect(() => {
    if (!can) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const go = () => void latest.current!(query).then((answer) => {
      if (!live) return;
      setGot({ query, answer });
      if (answer.more === true) timer = setTimeout(go, PACE.againMs);
    }, () => undefined);
    timer = setTimeout(go, query === "" ? 0 : PACE.typedMs);
    return () => { live = false; clearTimeout(timer); };
  }, [query, can]);
  return can && got !== undefined && query.startsWith(got.query) ? got.answer : undefined;
}

export function SearchWindow(p: SearchProps) {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<FoundKind | undefined>(p.kind);
  const [filters, setFilters] = useState<readonly Filter[]>([]);
  /** What is typed after the slash, while the filters are listed. */
  const [filtering, setFiltering] = useState<string | undefined>(undefined);
  const [marked, setMarked] = useState(0);
  const [menu, setMenu] = useState<string | undefined>(undefined);
  const [wantsBox, setComposing] = useState(p.composing === true);
  // The box comes from another part, which may arrive a moment after the window.
  const composing = wantsBox && p.compose !== undefined;
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const dots = useRef<HTMLButtonElement>(null);
  const id = useId();
  const now = useMemo(() => Date.now(), []);
  useLayoutEffect(() => { if (!composing) field.current?.focus(); }, [composing]);

  const asked = query.trim();
  // One letter of an alphabet is in every message; one sign of Japanese, Chinese or Korean is a word.
  const said = useAnswer(asked, /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u.test(asked) ? 1 : 2, p.ask === undefined ? undefined : async (q) => {
    const limit = 30;
    const r = (await p.ask!("session.search", { query: q.slice(0, 200), limit: limit + 1 })) as { hits: SaidHit[]; old: { id: string; title?: string; at: number }[]; reading: boolean; cut: boolean; away?: string[] };
    return { hits: r.hits.slice(0, limit), old: r.old, more: r.reading, cut: r.cut, limited: r.hits.length > limit, away: r.away ?? [] };
  });
  // The words filter what an answer to shorter ones still holds.
  const library = useAnswer(asked, 0, p.ask === undefined || p.onFile === undefined ? undefined : async (q) => {
    const r = (await p.ask!("library.list", { ...(q === "" ? {} : { query: q.slice(0, 200) }), limit: 40 })) as { items: Library[]; asking: boolean; more: boolean };
    return { items: r.items, more: r.asking, limited: r.more };
  });
  const routines = useAnswer("", 0, p.ask === undefined || p.onRoutines === undefined ? undefined : async () => (await p.ask!("coderoutines.list", {})) as { routines: Routine[]; more?: boolean });
  const previews = usePreviews(p.ask);

  const { onSession, onOld, onFile, off, here } = p;
  // The shell hands these over anew on every change of anything: the list is made again only when they say something else.
  const waits = useMemo(() => p.waits, [[...p.waits].join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const latest = useRef(p);
  latest.current = p;
  const actions = useMemo(() => p.actions, [p.actions.map((a) => `${a.id}\t${a.title}\t${a.value ?? ""}`).join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const done = useCallback((act: () => void) => () => { latest.current.onClose(); act(); }, []);
  /** Why what was last picked beside a row didn't happen. */
  const [notDone, setNotDone] = useState<string | undefined>(undefined);
  const act = useCallback((work: () => Promise<unknown>, then: () => void = () => undefined) => () => {
    setNotDone(undefined);
    // (A file that couldn't be opened is answered with its reason.)
    void work().then((r) => { const { why, exists } = (r ?? {}) as { why?: unknown; exists?: unknown }; if (typeof why === "string") setNotDone(saidWords(why)); else if (exists === false) setNotDone(S.fileGone); else then(); }, (err: unknown) => setNotDone(errorWords(err)));
  }, []);
  const canWindow = p.onWindow !== undefined, canOrganize = p.onOrganize !== undefined, canOpen = p.onFileOpen !== undefined;
  const sessions = useMemo((): Item[] => {
    const views = new Map(p.sessions.map((s) => [s.id, s] as const));
    // A chat is one row, by the version in front; another one has a row only for words that stand in it alone.
    const front = new Set(oneOfEach(p.sessions, p.shown).map((s) => s.id));
    return sessionThings(p.sessions, { off, untitled: S.untitled, offline: S.isOffline, archived: S.archived, ...(here === undefined ? {} : { here }) }).map((t) => {
      const v = views.get(t.id)!;
      const waiting = waits.has(t.id) || (v.needsYou !== undefined && v.needsYou.cards + v.needsYou.questions > 0);
      const works = !waiting && RUNS.has(v.status);
      return {
        ...t, icon: <IconFindSession />, side: when(v.updatedAt, now), ...(front.has(t.id) ? {} : { behind: true as const }), ...(waiting ? { waits: true as const } : {}), run: () => onSession(t.id),
        tags: [...(t.tags ?? []), ...(waiting ? ["waits"] : works ? ["works"] : [])],
        more: [
          ...(canWindow && v.archived !== true ? [{ id: "window", label: S.openInWindow, action: true, onPick: done(() => latest.current.onWindow!(t.id)) }] : []),
          ...(canOrganize && v.archived !== true ? [{ id: "pin", label: v.pinned === true ? S.unpin : S.pin, action: true, onPick: act(() => latest.current.onOrganize!(t.id, { pinned: v.pinned !== true })) }] : []),
          ...(canOrganize ? [{ id: "archive", label: v.archived === true ? S.putBack : S.archive, action: true, onPick: act(() => latest.current.onOrganize!(t.id, { archived: v.archived !== true })) }] : []),
        ],
      };
    });
  }, [p.sessions, p.shown, waits, off, here, now, canWindow, canOrganize]); // eslint-disable-line react-hooks/exhaustive-deps
  const things = useMemo((): Item[] => [
    ...sessions,
    ...(said?.old ?? []).map((o): Item => ({ id: `old:${o.id}`, kind: "session", title: o.title?.trim() ? o.title : S.untitled, detail: S.beforeMoss, words: asked, at: o.at, icon: <IconFindSession />, side: when(o.at, now), run: () => onOld(o.id, o.title) })),
    ...projectThings(p.sessions).map((t): Item => ({ ...t, icon: <IconProject />, side: when(t.at!, now), tags: [`in:${t.title}`], run: () => onSession(t.id) })),
    ...(library?.items ?? []).map((f): Item => {
      const session = f.session;
      return {
        id: f.id, file: f.id, kind: "file", title: f.name, detail: [session === undefined ? S.yours : f.project?.name ?? f.title, f.off === true ? S.isOffline(f.computer) : undefined].filter((x) => x !== undefined).join(" · "), at: f.at,
        icon: documentIcon(f.name), side: when(f.at, now), ...(f.bot === undefined ? {} : { words: f.bot.name }), ...(f.off === true ? { off: true as const } : {}), tags: [`on:${f.computer}`, ...(f.project !== undefined ? [`in:${f.project.name}`] : [])],
        run: () => (f.off === true && session !== undefined ? onSession(session) : onFile?.(f.id)),
        more: [
          ...(canOpen && f.off !== true ? (["open", "reveal"] as const).map((how) => ({ id: how, label: how === "open" ? S.openInApp : S.showInFolder, action: true, onPick: act(() => latest.current.onFileOpen!(f.id, how), () => latest.current.onClose()) })) : []),
          ...(session !== undefined ? [{ id: "session", label: f.chat === true ? S.goToChat : S.goToSession, action: true, onPick: done(() => latest.current.onSession(session)) }] : []),
        ],
      };
    }),
    ...(routines?.routines ?? []).map((r): Item => ({
      id: `routine:${r.computer}:${r.id}`, kind: "routine", title: r.name, icon: <IconRoutine />, words: r.computer,
      detail: [r.offline === true ? S.isOffline(r.computer) : r.computer !== here ? r.computer : undefined, r.state === "paused" ? S.paused : undefined].filter((x) => x !== undefined).join(" · "),
      ...(r.needsYou === true ? { waits: true as const } : {}), tags: [`on:${r.computer}`, ...(r.needsYou === true ? ["waits"] : r.running !== undefined ? ["works"] : [])], run: () => latest.current.onRoutines?.(),
    })),
    ...actions.filter((a) => a.unavailable === undefined && a.takes === undefined).map((a): Item => ({
      id: a.id, kind: a.setting === true ? "setting" : "action", title: a.title, ...(a.setting === true ? { detail: a.about } : {}), words: (a.words ?? []).join(" "),
      icon: a.icon ?? (a.setting === true ? <IconGear /> : <IconAction />), ...(a.value !== undefined ? { side: a.value } : {}), run: () => latest.current.actions.find((x) => x.id === a.id)?.run(),
    })),
  ], [sessions, said, library, routines, p.sessions, actions, now, canOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const kept = useMemo(() => (filters.length === 0 ? things : things.filter((t) => filters.every((f) => t.tags?.includes(f.id) === true))), [things, filters]);
  const hits = useMemo(() => {
    const front = new Map(oneOfEach(p.sessions, p.shown).map((s) => [chatOf(s), s.id]));
    const of = new Map(p.sessions.map((s) => [s.id, chatOf(s)]));
    return said?.hits.map((h) => {
      const one = front.get(of.get(h.session) ?? "");
      return one !== undefined && one !== h.session && h.seq !== undefined && sharesPlace(one, { session: h.session, seq: h.seq }, p.sessions) ? { ...h, session: one } : h;
    });
  }, [said, p.sessions, p.shown]);
  const groups = useMemo(() => groupsOf(kept, asked, only, hits, filters.length > 0), [kept, asked, only, hits, filters]);
  const rows = groups.flatMap((g) => g.rows);
  const searchesSessions = only === undefined || only === "session";
  const limited = groups.some(g => g.limited) || (searchesSessions && said?.limited) ||
    ((only === "file" || (only === undefined && (asked !== "" || filters.length > 0))) && library?.limited);
  const offered = useMemo(() => {
    if (filtering === undefined) return [];
    const words = wordsOf(filtering);
    return filtersOf(things, { waits: S.tabNeedsYou, works: S.working, away: S.archived }).filter((f) => !filters.some((x) => x.id === f.id) && (words.length === 0 || fit({ id: f.id, kind: "action", title: f.label }, words) > 0));
  }, [filtering, things, filters]);
  const count = filtering === undefined ? rows.length : offered.length;
  const at = Math.min(marked, count - 1);
  const chosen = filtering === undefined ? rows[at]?.thing : undefined;
  const tiles = only === "file" && filtering === undefined;
  const kinds = TABS.filter((k) => (k !== "file" || library !== undefined) && (k !== "routine" || routines !== undefined));

  const pick = (row: (typeof rows)[number] | undefined) => {
    if (row === undefined) return;
    p.onClose();
    if (row.said !== undefined) onSession(row.thing.id, row.said.seq);
    else row.thing.run();
  };
  const addFilter = (f: Filter | undefined) => {
    if (f === undefined) return;
    setFilters((all) => [...all, f]);
    setFiltering(undefined);
    setMarked(0);
    field.current?.focus();
  };
  const move = (to: number) => {
    setMarked(to);
    list.current?.querySelectorAll<HTMLElement>('[role="option"]')[to]?.scrollIntoView?.({ block: "nearest" });
  };
  const show = (kind: FoundKind | undefined) => { setOnly(kind); setFiltering(undefined); setMarked(0); list.current?.scrollTo?.({ top: 0 }); field.current?.focus(); };
  const turn = (by: number) => { const all = [undefined, ...kinds]; show(all[(all.indexOf(only) + by + all.length) % all.length]); };
  const openMenu = () => { if ((chosen?.more?.length ?? 0) > 0) setMenu((m) => (m === chosen!.id ? undefined : chosen!.id)); };
  const listFilters = () => { setFiltering((f) => (f === undefined ? "" : undefined)); setMarked(0); field.current?.focus(); };
  const onKeyDown = (e: KeyboardEvent) => {
    // A key that writes a word with an input method (its Return takes the word) is the method's; one a menu here took is the menu's.
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const alone = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const el = field.current;
    const inField = el !== null && e.target === el;
    if (e.key === "Tab" && alone && p.compose !== undefined && (inField || composing)) setComposing(!composing);
    else if (e.key === "Escape") { if (filtering !== undefined && !composing) setFiltering(undefined); else p.onClose(); }
    else if (composing) return;
    else if (e.key === "Enter" && e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) openMenu();
    else if (!alone || count === 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) return;
    else if (e.key === "ArrowDown") move(tiles ? tileStep(at, count, 1, COLUMNS) : (at + 1) % count);
    else if (e.key === "ArrowUp") move(tiles ? tileStep(at, count, -1, COLUMNS) : (at - 1 + count) % count);
    else if (e.key === "Enter" && inField) { if (filtering !== undefined) addFilter(offered[at]); else pick(rows[at]); }
    else if (e.key === "Backspace" && inField && el.value === "" && filters.length > 0) setFilters(filters.slice(0, -1));
    else if (e.key === "ArrowRight" && inField && el.selectionStart === el.value.length) turn(1);
    else if (e.key === "ArrowLeft" && inField && el.selectionEnd === 0) turn(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const typed = (value: string) => {
    setMarked(0);
    list.current?.scrollTo?.({ top: 0 });
    if (filtering !== undefined) setFiltering(value.startsWith("/") ? value.slice(1) : undefined);
    else if (query === "" && value === "/") setFiltering("");
    else setQuery(value);
  };

  // The marked file's picture stands beside the window, level with its row; the row's menu under its dots, inside the window.
  const [place, setPlace] = useState<{ row: number; menu: number } | undefined>(undefined);
  const beside = p.beside === true && !tiles && chosen?.file !== undefined && previews.of(chosen.file) !== undefined;
  const marks = `${chosen?.id ?? ""} ${menu ?? ""} ${beside}`;
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.getBoundingClientRect();
    const all = box.current?.getBoundingClientRect();
    const layer = box.current?.parentElement?.getBoundingClientRect();
    if (row === undefined || all === undefined || layer === undefined) return setPlace(undefined);
    const high = box.current?.querySelector(".cl-search__menu")?.getBoundingClientRect().height ?? 0;
    setPlace({ row: Math.round(row.top - layer.top), menu: Math.round(Math.max(8, Math.min(row.bottom - all.top + 2, all.height - high - 8))) });
  }, [marks]);
  useEffect(() => { if (menu !== undefined && chosen?.id !== menu) setMenu(undefined); }, [menu, chosen?.id]);

  // The menu hands the focus to its dots; the search's place for it is the field.
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const hadMenu = useRef(false);
  useEffect(() => { if (hadMenu.current && menu === undefined) field.current?.focus(); hadMenu.current = menu !== undefined; }, [menu]);

  const key = (word: string, keys: readonly string[], act?: () => void) => {
    const inner = <>{word}<span className="cl-search__caps">{keys.map((k) => <kbd key={k} data-word={k.length > 1 || undefined}>{k === "↵" ? returnSign() : k}</kbd>)}</span></>;
    return act === undefined ? <span className="cl-search__key">{inner}</span> : <button type="button" tabIndex={-1} className="cl-search__key" onMouseDown={(e) => e.preventDefault()} onClick={act}>{inner}</button>;
  };
  const alt = onMac() ? "⌥" : "Alt";
  if (composing) {
    return (
      <div ref={box} className="cl-search" data-compose="" role="dialog" aria-modal="true" aria-label={S.newSession} onKeyDown={onKeyDown}>
        {p.compose!(query, setQuery)}
        <div className="cl-search__keys">
          {key(S.keySend, ["↵"])}
          {key(S.keyAttach, onMac() ? ["⌘", "U"] : ["Ctrl", "U"])}
          <span className="cl-search__still" />
          {key(S.search, ["Tab"], () => setComposing(false))}
        </div>
      </div>
    );
  }
  let n = -1;
  return (
    <>
      <div ref={box} className="cl-search" role="dialog" aria-modal="true" aria-label={S.search} data-none={count === 0 || undefined} onKeyDown={onKeyDown}>
        <div className="cl-search__top">
          {filters.map((f) => (
            <button key={f.id} type="button" tabIndex={-1} className="cl-search__filter" aria-label={S.takeFilterOff(f.label)} title={S.takeFilterOff(f.label)} onMouseDown={(e) => e.preventDefault()} onClick={() => setFilters(filters.filter((x) => x.id !== f.id))}>{f.label}</button>
          ))}
          <input ref={field} className="cl-search__field" type="text" role="combobox" aria-expanded="true" aria-controls={`${id}list`} aria-autocomplete="list"
            {...(count > 0 ? { "aria-activedescendant": `${id}${at}` } : {})} aria-label={S.search} placeholder={S.search} spellCheck={false} autoComplete="off" maxLength={200}
            value={filtering === undefined ? query : `/${filtering}`} onChange={(e) => typed(e.target.value)} />
          <button type="button" className="cl-search__close" aria-label={S.closeSearch} title={S.closeSearch} onClick={p.onClose}><IconClose /></button>
        </div>
        <div className="cl-search__kinds" role="group" aria-label={S.searchIn}>
          {[undefined, ...kinds].map((k) => (
            <button type="button" key={k ?? "all"} className="cl-search__kind" aria-pressed={only === k} onClick={() => show(k)}>{k === undefined ? S.searchAll : S.found[k]}</button>
          ))}
        </div>
        <div className="cl-search__list" id={`${id}list`} role="listbox" aria-label={filtering === undefined ? S.results : S.keyFilters} ref={list} data-tiles={tiles || undefined}>
          {filtering !== undefined && (["state", "environment", "project"] as const).map((g) => {
            const some = offered.filter((f) => f.group === g);
            return some.length === 0 ? null : (
              <div key={g} role="group" aria-label={S.filterGroups[g]} className="cl-search__group">
                <div className="cl-search__heading" aria-hidden="true">{S.filterGroups[g]}</div>
                {some.map((f) => {
                  const i = ++n;
                  return (
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the keys are the field's
                    <div key={f.id} id={`${id}${i}`} role="option" aria-selected={i === at} className="cl-search__row" onMouseMove={() => { if (i !== at) setMarked(i); }} onMouseDown={(e) => e.preventDefault()} onClick={() => addFilter(f)}>
                      <span className="cl-search__words"><span className="cl-search__line"><span className="cl-search__title">{f.label}</span></span></span>
                      {i === at && <span className="cl-search__return" aria-hidden="true">{returnSign()}</span>}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {filtering === undefined && groups.map((g) => (
            <div key={g.kind} role="group" aria-label={g.kind === "recent" ? S.latest : S.found[g.kind]} className="cl-search__group">
              {only === undefined && <div className="cl-search__heading" aria-hidden="true">{g.kind === "recent" ? S.latest : S.found[g.kind]}</div>}
              {g.rows.map((row) => {
                const i = ++n;
                const { thing: t, said: hit } = row;
                const on = i === at;
                const common = { id: `${id}${i}`, role: "option", "aria-selected": on, onMouseMove: () => { if (!on) setMarked(i); }, onMouseDown: (e: { preventDefault(): void }) => e.preventDefault(), onClick: () => pick(row) } as const;
                if (tiles) {
                  return (
                    // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the keys are the field's
                    <div key={t.id} {...common} className="cl-search__tile">
                      <Preview className="cl-search__picture" of={previews.of(t.file!)} icon={t.icon} />
                      <span className="cl-search__line">{t.title}</span>
                      <span className="cl-search__time">{t.off === true ? t.detail : t.side}</span>
                    </div>
                  );
                }
                const state = t.waits === true ? S.tabNeedsYou : t.tags?.includes("works") === true ? S.working : undefined;
                const side = state ?? (only !== undefined || t.kind === "setting" ? t.side : undefined);
                return (
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the keys are the field's
                  <div key={t.id} {...common} className="cl-search__row" data-said={hit !== undefined || undefined}>
                    <span className="cl-search__icon" aria-hidden="true">{t.icon}</span>
                    <span className="cl-search__words">
                      <span className="cl-search__line">
                        <span className="cl-search__title">{t.title}</span>
                        {t.detail !== undefined && t.detail !== "" && <span className="cl-search__detail"> · {t.detail}</span>}
                      </span>
                      {hit !== undefined && <span className="cl-search__said">{hit.by === "person" ? S.youSaid(hit.text) : hit.text}</span>}
                    </span>
                    {side !== undefined && (!on || state !== undefined || t.kind === "setting") && <span className="cl-search__side" data-waits={t.waits}>{side}</span>}
                    {on && (t.more?.length ?? 0) > 0 && (
                      <button ref={dots} type="button" tabIndex={-1} className="cl-search__dots" aria-haspopup="menu" aria-expanded={menu === t.id} aria-label={S.rowActions(t.title)} title={S.keyActions} onClick={(e) => { e.stopPropagation(); openMenu(); }}><IconMore /></button>
                    )}
                    {on && <span className="cl-search__return" aria-hidden="true">{returnSign()}</span>}
                  </div>
                );
              })}
            </div>
          ))}
          {count === 0 && (
            <div className="cl-search__none">
              <p role="status">{said?.more === true && filtering === undefined ? S.stillLooking : only === undefined || filtering !== undefined ? S.nothingFound : S.nothingIn(S.found[only])}</p>
              {only !== undefined && filtering === undefined && <button type="button" className="cl-search__all" onClick={() => show(undefined)}>{S.searchEverything}</button>}
            </div>
          )}
          {filtering === undefined && searchesSessions && said?.cut && <p className="cl-search__away" role="status">{S.olderNotSearched}</p>}
          {filtering === undefined && limited && <p className="cl-search__away" role="status">{S.searchLimited}</p>}
          {said !== undefined && said.away.length > 0 && filtering === undefined && searchesSessions && <p className="cl-search__away" role="status">{S.notSearched(said.away)}</p>}
        </div>
        {notDone !== undefined && <p className="cl-search__away" role="alert">{notDone}</p>}
        <div className="cl-search__keys">
          {key(S.keyClose, ["Esc"], p.onClose)}
          {key(S.keyKind, ["←", "→"], () => turn(1))}
          {key(S.keyFilters, ["/"], listFilters)}
          {(chosen?.more?.length ?? 0) > 0 && key(S.keyActions, [alt, "↵"], openMenu)}
          <span className="cl-search__still">{rows.length > 0 && filtering === undefined && said?.more === true ? S.stillLooking : ""}</span>
          {p.compose !== undefined && key(S.keyCompose, ["Tab"], () => setComposing(true))}
        </div>
        {menu !== undefined && chosen?.id === menu && (
          <div className="cl-search__menu" style={{ top: place?.menu ?? 0 }}>
            <ChoiceMenu label={S.rowActions(chosen.title)} side="end" place="below" sections={[{ items: [{ id: "go", label: S.openRow, action: true, onPick: () => pick(rows[at]) }, ...chosen.more!] }]} opener={dots} onClose={closeMenu} />
          </div>
        )}
      </div>
      {beside && place !== undefined && (
        <div className="cl-search__beside" style={{ top: place.row }} aria-hidden="true">
          <Preview className="cl-search__sheet" of={previews.of(chosen!.file!)} icon={chosen!.icon} />
          <span className="cl-search__line">{[chosen!.detail, chosen!.side].filter((x) => x !== undefined && x !== "").join(" · ")}</span>
        </div>
      )}
    </>
  );
}
