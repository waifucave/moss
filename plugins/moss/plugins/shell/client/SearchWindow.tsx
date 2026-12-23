// The one search window (the look reference of 2026-12-22): the person's sessions by title, project, folder, environment and what was said in them,
// their projects, the files the sessions made, the settings and what the window can do. Opened by the sidebar's Search and by ⌘K.
//
// It narrows on every key from what the window holds already (`find.ts`); the words said in sessions and the files come from the engine a moment
// later and join the list. The focus stays in the field: the arrows move the marked row, Return picks it, the left and right arrows at the
// field's ends change the kind, Escape closes.
//
// A press or Return runs what a row does at once, inside that press (what it asks of the engine needs it).
import type { WindowAction } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { documentIcon, IconAction, IconClose, IconFindSession, IconGear, IconProject } from "./icons";
import { groupsOf, KINDS, projectThings, sessionThings, when, type FoundKind, type SaidHit, type Thing } from "./find";
import { S } from "./strings";

export interface SearchProps {
  sessions: readonly SessionView[];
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
  onOld(id: string): void;
  /** A file on its page beside the others; without one there are no files here. */
  onFile?: (id: string) => void;
  onClose(): void;
  /** The kind it opens on. */
  kind?: FoundKind;
}

interface Item extends Thing { icon: ReactNode; side?: string; waits?: true; off?: true; run(): void }
/** `session`: what made it; without one it is the person's own, made in the library. */
interface Library { id: string; name: string; at: number; session?: string; title?: string; computer: string; project?: { name: string }; off?: true }

/** How long after a key the engine is asked, and how long until the same is asked again while it still reads. Seams for the tests. */
export const PACE = { typedMs: 120, againMs: 400 };
const RUNS: ReadonlySet<string> = new Set(["starting", "prompting", "cancelling"]);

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
  const [marked, setMarked] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const now = useMemo(() => Date.now(), []);
  useLayoutEffect(() => field.current?.focus(), []);

  const asked = query.trim();
  const said = useAnswer(asked, 2, p.ask === undefined ? undefined : async (q) => {
    const r = (await p.ask!("session.search", { query: q.slice(0, 200), limit: 30 })) as { hits: SaidHit[]; old: { id: string; title?: string; at: number }[]; reading: boolean };
    return { hits: r.hits, old: r.old, more: r.reading };
  });
  // The words filter what an answer to shorter ones still holds.
  const library = useAnswer(asked, 0, p.ask === undefined || p.onFile === undefined ? undefined : async (q) => {
    const r = (await p.ask!("library.list", { ...(q === "" ? {} : { query: q.slice(0, 200) }), limit: 20 })) as { items: Library[]; asking: boolean };
    return { items: r.items, more: r.asking };
  });

  const { onSession, onOld, onFile, off, here } = p;
  // The shell hands these over anew on every change of anything: the list is made again only when they say something else.
  const waits = useMemo(() => p.waits, [[...p.waits].join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const actionsNow = useRef(p.actions);
  actionsNow.current = p.actions;
  const actions = useMemo(() => p.actions, [p.actions.map((a) => `${a.id}\t${a.title}\t${a.value ?? ""}`).join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const sessions = useMemo((): Item[] => {
    const views = new Map(p.sessions.map((s) => [s.id, s] as const));
    return sessionThings(p.sessions, { off, untitled: S.untitled, offline: S.isOffline, archived: S.archived, ...(here === undefined ? {} : { here }) }).map((t) => {
      const v = views.get(t.id)!;
      const waiting = waits.has(t.id) || (v.needsYou !== undefined && v.needsYou.cards + v.needsYou.questions > 0);
      return { ...t, icon: <IconFindSession />, side: waiting ? S.tabNeedsYou : RUNS.has(v.status) ? S.working : when(v.updatedAt, now), ...(waiting ? { waits: true as const } : {}), run: () => onSession(t.id) };
    });
  }, [p.sessions, waits, off, here, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const things = useMemo((): Item[] => [
    ...sessions,
    ...(said?.old ?? []).map((o): Item => ({ id: `old:${o.id}`, kind: "session", title: o.title?.trim() ? o.title : S.untitled, detail: S.beforeMoss, words: asked, at: o.at, icon: <IconFindSession />, side: when(o.at, now), run: () => onOld(o.id) })),
    ...projectThings(p.sessions).map((t): Item => ({ ...t, icon: <IconProject />, side: when(t.at!, now), run: () => onSession(t.id) })),
    ...(library?.items ?? []).map((f): Item => ({
      id: f.id, kind: "file", title: f.name, detail: [f.session === undefined ? S.yours : f.project?.name ?? f.title, f.off === true ? S.isOffline(f.computer) : undefined].filter((x) => x !== undefined).join(" · "), at: f.at,
      icon: documentIcon(f.name), side: when(f.at, now), run: () => (f.off === true && f.session !== undefined ? onSession(f.session) : onFile?.(f.id)),
    })),
    ...actions.filter((a) => a.unavailable === undefined && a.takes === undefined).map((a): Item => ({
      id: a.id, kind: a.setting === true ? "setting" : "action", title: a.title, ...(a.setting === true ? { detail: a.about } : {}), words: (a.words ?? []).join(" "),
      icon: a.icon ?? (a.setting === true ? <IconGear /> : <IconAction />), ...(a.keys ?? a.value) !== undefined ? { side: a.keys ?? a.value } : {}, run: () => actionsNow.current.find((x) => x.id === a.id)?.run(),
    })),
  ], [sessions, said, library, p.sessions, actions, now]); // eslint-disable-line react-hooks/exhaustive-deps

  const groups = useMemo(() => groupsOf(things, asked, only, said?.hits), [things, asked, only, said]);
  const rows = groups.flatMap((g) => g.rows);
  const at = Math.min(marked, rows.length - 1);
  const kinds = KINDS.filter((k) => k !== "action" && (k !== "file" || library !== undefined));

  const pick = (row: (typeof rows)[number] | undefined) => {
    if (row === undefined) return;
    p.onClose();
    if (row.said !== undefined) onSession(row.thing.id, row.said.seq);
    else row.thing.run();
  };
  const move = (to: number) => {
    setMarked(to);
    list.current?.querySelectorAll<HTMLElement>('[role="option"]')[to]?.scrollIntoView?.({ block: "nearest" });
  };
  const show = (kind: FoundKind | undefined) => { setOnly(kind); setMarked(0); list.current?.scrollTo?.({ top: 0 }); field.current?.focus(); };
  const turn = (by: number) => { const all = [undefined, ...kinds]; show(all[(all.indexOf(only) + by + all.length) % all.length]); };
  const onKeyDown = (e: KeyboardEvent) => {
    // A key that writes a word with an input method (its Return takes the word) is the method's.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const plainKey = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const el = field.current!;
    const inField = e.target === el;
    if (e.key === "Escape") p.onClose();
    else if (!plainKey || rows.length === 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) return;
    else if (e.key === "ArrowDown") move((at + 1) % rows.length);
    else if (e.key === "ArrowUp") move((at - 1 + rows.length) % rows.length);
    else if (e.key === "Enter" && inField) pick(rows[at]);
    else if (e.key === "ArrowRight" && inField && el.selectionStart === el.value.length) turn(1);
    else if (e.key === "ArrowLeft" && inField && el.selectionEnd === 0) turn(-1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  let n = -1;
  return (
    <div className="cl-search" role="dialog" aria-modal="true" aria-label={S.search} onKeyDown={onKeyDown}>
      <div className="cl-search__top">
        <input ref={field} className="cl-search__field" type="text" role="combobox" aria-expanded="true" aria-controls={`${id}list`} aria-autocomplete="list"
          {...(rows.length > 0 ? { "aria-activedescendant": `${id}${at}` } : {})} aria-label={S.search} placeholder={S.search} spellCheck={false} autoComplete="off" maxLength={200}
          value={query} onChange={(e) => { setQuery(e.target.value); setMarked(0); list.current?.scrollTo?.({ top: 0 }); }} />
        <button type="button" className="cl-search__close" aria-label={S.closeSearch} title={S.closeSearch} onClick={p.onClose}><IconClose /></button>
      </div>
      <div className="cl-search__kinds" role="group" aria-label={S.searchIn}>
        {[undefined, ...kinds].map((k) => (
          <button type="button" key={k ?? "all"} className="cl-search__kind" aria-pressed={only === k} onClick={() => show(k)}>{k === undefined ? S.searchAll : S.found[k]}</button>
        ))}
      </div>
      <div className="cl-search__list" id={`${id}list`} role="listbox" aria-label={S.results} ref={list}>
        {groups.map((g) => (
          <div key={g.kind} role="group" aria-label={S.found[g.kind]} className="cl-search__group">
            {only === undefined && <div className="cl-search__heading" aria-hidden="true">{asked === "" && g.kind === "session" ? S.latest : S.found[g.kind]}</div>}
            {g.rows.map((row) => {
              const i = ++n;
              const { thing: t, said: hit } = row;
              return (
                // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- the keys are the field's
                <div key={t.id} id={`${id}${i}`} role="option" aria-selected={i === at} className="cl-search__row" data-said={hit !== undefined || undefined}
                  onMouseMove={() => { if (i !== at) setMarked(i); }} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(row)}>
                  <span className="cl-search__icon" aria-hidden="true">{t.icon}</span>
                  <span className="cl-search__words">
                    <span className="cl-search__line">
                      <span className="cl-search__title">{t.title}</span>
                      {t.detail !== undefined && t.detail !== "" && <span className="cl-search__detail"> · {t.detail}</span>}
                    </span>
                    {hit !== undefined && <span className="cl-search__said">{hit.by === "person" ? S.youSaid(hit.text) : hit.text}</span>}
                  </span>
                  {t.side !== undefined && <span className="cl-search__side" data-waits={t.waits}>{t.side}</span>}
                </div>
              );
            })}
          </div>
        ))}
        {rows.length === 0 && (
          <div className="cl-search__none">
            <p role="status">{said?.more === true ? S.stillLooking : only === undefined ? S.nothingFound : S.nothingIn(S.found[only])}</p>
            {only !== undefined && <button type="button" className="cl-search__all" onClick={() => show(undefined)}>{S.searchEverything}</button>}
          </div>
        )}
      </div>
      <div className="cl-search__keys" aria-hidden="true">
        <span>{S.keyClose}<kbd>Esc</kbd></span>
        <span>{S.keyKind}<kbd>←</kbd><kbd>→</kbd></span>
        <span className="cl-search__still">{rows.length > 0 && said?.more === true ? S.stillLooking : ""}</span>
        <span>{S.keyOpen}<kbd>↵</kbd></span>
      </div>
    </div>
  );
}

