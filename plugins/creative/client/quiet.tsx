import { kitText as editorText } from "@waifucave/moss-plugin-sdk/ui";
// The strip over an editor's canvas in the Quiet style (vendor/craft/README.md): the document's name with its menu of
// file actions, then undo, all options and the one black button. Nothing is behind them but the page. The canvas fills
// the panel; what rests on it further down (the bar, the bubble, the cards) the editor draws itself, with the same
// measures (vendor/craft/quiet/moss_quiet.rs). The Office and Media panels use this file too, at bundle time.
import { MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { inWords } from "../../office/client/said";
import { stemOf } from "../shared/rename";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/** What the editor says shows on its canvas (`data-quiet`). */
export interface QuietState { left: boolean; right: boolean; /** The ink that reads on the page behind the strip. */ ink: "light" | "dark"; /** Whether something undone can be done again; unsaid by an editor that doesn't tell. */ redo?: boolean; /** The server a link online would put the file on; none without online sharing. */ online?: string; /** The editor shows something else than its page and its parts (a presentation): the strip isn't there either. */ away?: boolean }

export interface QuietItem {
  id: string;
  label: string;
  run: () => unknown;
  /** The key that does the same, as the menu shows it. */
  keys?: string;
  /** One line under it. */
  note?: string;
  /** Attributes a row is found by (`data-…`). */
  data?: Record<`data-${string}`, string>;
}

export interface QuietTopProps {
  name: string;
  /** Where the file is, on hover. */
  title?: string;
  dirty: boolean;
  ready: boolean;
  /** Gives the document's file another name; absent while it has no file here to rename. */
  rename?: (name: string) => unknown;
  /** The name's menu, in groups. */
  menu: readonly (readonly QuietItem[])[];
  /** The list at the left (layers, slides, sheets, media) and the options at the right; absent when the editor has none. */
  left?: { label: string; press: () => unknown };
  right?: { label: string; press: () => unknown };
  undo: QuietItem;
  redo: QuietItem;
  /** The steps Undo goes back through, the last one first, for an editor that names them: a secondary click on Undo, or holding it, lists them. */
  steps?: { list: () => Promise<readonly string[]>; undo: (count: number) => unknown };
  /** The black button's card: what stays with the person first. A link online is offered only by an editor that names its
   *  server (`QuietState.online`), with where the file goes; nothing is sent before that is pressed. */
  share?: { keep: readonly QuietItem[]; online: () => unknown };
  /** What the black button does at once, for an editor whose main act isn't to share. */
  main?: QuietItem;
  /** The panel the strip is in, by its plugin: what the acceptance rows find the name and the unsaved mark by. */
  kind?: "creative" | "office" | "media";
  state: QuietState;
  note?: { text: string; error?: boolean };
  busy?: string;
  /** Its words show at once. */
  held?: true;
  /** Attributes of the strip itself. */
  data?: Record<`data-${string}`, string>;
}

const REST: QuietState = { left: false, right: false, ink: "dark" };

/** What `data-quiet` says; anything else is a canvas at rest. */
export function quietState(value: string | null | undefined): QuietState {
  try {
    const v = JSON.parse(value ?? "") as Partial<QuietState> | null;
    return { left: v?.left === true, right: v?.right === true, ink: v?.ink === "light" ? "light" : "dark", ...(v?.away === true ? { away: true } : {}), ...(typeof v?.redo === "boolean" ? { redo: v.redo } : {}), ...(typeof v?.online === "string" && v.online !== "" ? { online: v.online } : {}) };
  } catch {
    return REST;
  }
}

/** Follows what the editor says on its canvas. Before it has said anything the ink is the appearance's. */
export function useQuiet(canvas: HTMLCanvasElement | undefined, appearance: "light" | "dark"): QuietState {
  const read = useCallback((): QuietState => canvas?.hasAttribute("data-quiet") ? quietState(canvas.getAttribute("data-quiet")) : { ...REST, ink: appearance === "dark" ? "light" : "dark" }, [canvas, appearance]);
  const [state, setState] = useState(read);
  useEffect(() => {
    setState(read());
    if (canvas === undefined) return;
    const seen = new MutationObserver(() => setState(read()));
    seen.observe(canvas, { attributes: true, attributeFilter: ["data-quiet"] });
    return () => seen.disconnect();
  }, [canvas, read]);
  return state;
}

/** Hears what the editor asks of its panel (`data-quiet-wants`, "3:import"): a thing only the panel can do. */
export function useWants(canvas: HTMLCanvasElement | undefined, want: (what: string) => void): void {
  const now = useRef(want);
  now.current = want;
  useEffect(() => {
    if (canvas === undefined) return;
    const seen = new MutationObserver(() => now.current((canvas.getAttribute("data-quiet-wants") ?? "").replace(/^\d+:/, "")));
    seen.observe(canvas, { attributes: true, attributeFilter: ["data-quiet-wants"] });
    return () => seen.disconnect();
  }, [canvas]);
}

/** Asks the editor for a card, or for one of its own commands (`run:<id>`). */
export function askQuiet(canvas: HTMLCanvasElement, app: string, what: string): void {
  canvas.dispatchEvent(new CustomEvent(`${app}:quiet`, { detail: what }));
  // The keyboard goes with it: the editor's own keys work on what just opened.
  canvas.focus({ preventScroll: true });
}

export function QuietTop(p: QuietTopProps) {
  const [open, setOpen] = useState<"file" | "share" | "steps" | undefined>(undefined);
  const [listed, setListed] = useState<readonly string[]>([]);
  const undoing = useRef<HTMLButtonElement>(null);
  const toggle = (which: "file" | "share") => setOpen(open === which ? undefined : which);
  // Redo shows while there is something to do again: as the editor says, else after an undo here, once for each.
  const [undone, setUndone] = useState(0);
  const redoes = p.state.redo ?? undone > 0;
  const opener = useRef<HTMLButtonElement>(null);
  const steps = p.steps;
  const listSteps = steps === undefined ? undefined : () => void steps.list().then((names) => { if (names.length > 0) { setListed(names); setOpen("steps"); } }, () => undefined);
  const hold = useHold(listSteps);
  const main = useRef<HTMLButtonElement>(null);
  const [naming, setNaming] = useState(false);
  const share = p.share;
  const rename = p.rename;
  const menu = rename === undefined ? p.menu : [[...(p.menu[0] ?? []), { id: "rename", label: editorText("moss.kit.editor.rename"), run: () => setNaming(true), data: { "data-quiet-rename": "" } }], ...p.menu.slice(1)];
  const kind = p.kind ?? "creative";
  const online: QuietItem[] = p.state.online === undefined || share === undefined ? [] : [{ id: "online", label: editorText("moss.kit.editor.online"), note: editorText("moss.kit.editor.upload", { site: p.state.online }), run: share.online, data: { "data-quiet-online": "" } }];
  const label = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = label.current;
    if (el === null) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [p.name]);
  // A word on what was done goes by itself; an error, or what is under way, stays.
  const said = useRef({ note: p.note, n: 0 });
  if (said.current.note !== p.note) said.current = { note: p.note, n: said.current.n + 1 };
  const button = (icon: MossIconName, text: string, press: () => unknown, o: { on?: boolean; data?: QuietItem["data"]; keys?: string } = {}) => (
    <button type="button" className="moss-quiet__button" aria-label={text} title={o.keys === undefined ? text : `${text} (${o.keys})`} disabled={!p.ready}
      {...(o.on !== undefined ? { "aria-pressed": o.on } : {})} {...o.data} onClick={() => void press()}>
      <MossIcon name={icon} size={18} />
    </button>
  );
  return (
    <header className="moss-quiet" hidden={p.state.away} data-ink={p.state.ink} {...p.data}>
      <style>{CSS}</style>
      <div className="moss-quiet__name">
        {p.left !== undefined ? button("sidebar", p.left.label, p.left.press, { on: p.state.left }) : null}
        {naming && rename !== undefined ? <NameField name={p.name} done={(name) => { setNaming(false); if (name !== undefined) void rename(name); requestAnimationFrame(() => opener.current?.focus()); }} /> : null}
        <button ref={opener} type="button" hidden={naming && rename !== undefined} className="moss-quiet__button moss-quiet__file" aria-haspopup="menu" aria-expanded={open === "file"} title={p.title ?? p.name} data-quiet-file="" onClick={() => toggle("file")}>
          {/* `<kind>__name`: where the acceptance rows read which file is open. */}
          <span ref={label} className={`moss-quiet__label ${kind}__name`} data-cut={cut || undefined}>{p.name}</span>
          {p.dirty ? <span className="moss-quiet__dot" role="img" aria-label={editorText("moss.kit.editor.dirty")} title={editorText("moss.kit.editor.dirty")} {...{ [`data-${kind}-dirty`]: "" }} /> : null}
          <MossIcon name="chevron-down" size={18} />
        </button>
      </div>
      <div className="moss-quiet__acts">
        {listSteps !== undefined ? (
          <button ref={undoing} type="button" className="moss-quiet__button" aria-label={p.undo.label} aria-haspopup="dialog" aria-expanded={open === "steps"} disabled={!p.ready} {...p.undo.data} {...hold}
            title={editorText("moss.kit.editor.stepsHint", { label: p.undo.label, keys: p.undo.keys === undefined ? "" : ` (${p.undo.keys})` })}
            onContextMenu={(e) => { e.preventDefault(); listSteps(); }}
            onClick={() => { if (hold.held()) return; setUndone((n) => n + 1); void p.undo.run(); }}>
            <MossIcon name="undo" size={18} />
          </button>
        ) : button("undo", p.undo.label, () => { setUndone((n) => n + 1); return p.undo.run(); }, { data: p.undo.data, keys: p.undo.keys })}
        {redoes ? button("redo", p.redo.label, () => { setUndone((n) => Math.max(0, n - 1)); return p.redo.run(); }, { data: p.redo.data, keys: p.redo.keys }) : null}
        {p.right !== undefined ? button("controls", p.right.label, p.right.press, { on: p.state.right }) : null}
        {p.main !== undefined ? <button type="button" className="moss-quiet__button moss-quiet__main" title={p.main.keys === undefined ? p.main.label : `${p.main.label} (${p.main.keys})`} disabled={!p.ready} data-quiet-main="" {...p.main.data} onClick={() => void p.main?.run()}>{p.main.label}</button> : null}
        {share !== undefined ? <button ref={main} type="button" className="moss-quiet__button moss-quiet__main" aria-haspopup="menu" aria-expanded={open === "share"} disabled={!p.ready} data-quiet-main="" onClick={() => toggle("share")}>{editorText("moss.kit.editor.share")}</button> : null}
      </div>
      {open === "file" ? <Menu label={editorText("moss.kit.editor.file")} groups={menu} ready={p.ready} opener={opener} close={() => setOpen(undefined)} /> : null}
      {open === "steps" && steps !== undefined ? <Steps names={listed} opener={undoing} close={() => setOpen(undefined)} undo={(n) => { setUndone((u) => u + n); void steps.undo(n); }} /> : null}
      {open === "share" && share !== undefined ? <Menu label={editorText("moss.kit.editor.share")} end groups={[share.keep, online]} ready={p.ready} opener={main} close={() => setOpen(undefined)} /> : null}
      {p.note !== undefined || p.busy !== undefined ? (
        <p key={p.busy !== undefined ? "busy" : said.current.n} data-passing={(p.busy === undefined && p.note?.error !== true) || undefined} className={`moss-quiet__note${p.note?.error === true ? " moss-quiet__note--error" : ""}`} role="status" data-creative-note="" data-busy={p.busy === undefined ? undefined : p.held === true ? "held" : true}>{inWords(p.busy ?? p.note?.text ?? "")}</p>
      ) : null}
    </header>
  );
}

/** A press held for half a second does `act` instead of its click. */
function useHold(act: (() => void) | undefined): { onPointerDown: () => void; onPointerUp: () => void; onPointerLeave: () => void; held: () => boolean } {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const was = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  return {
    onPointerDown: () => { was.current = false; stop(); if (act !== undefined) timer.current = setTimeout(() => { was.current = true; act(); }, 500); },
    onPointerUp: stop,
    onPointerLeave: stop,
    held: () => { const h = was.current; was.current = false; return h; },
  };
}

/** What Undo goes back through, the last step first: a step takes the ones above it along, and the line below says how many. */
function Steps({ names, opener, close, undo }: { names: readonly string[]; opener: { current: HTMLButtonElement | null }; close: () => void; undo: (count: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const [to, setTo] = useState(1);
  const shut = useRef(close);
  shut.current = close;
  useEffect(() => {
    list.current?.querySelector<HTMLElement>("[role=option]")?.focus();
    const outside = (e: Event) => {
      const at = e.target as Node | null;
      if (at !== null && !list.current?.contains(at) && !opener.current?.contains(at)) shut.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [opener]);
  const go = (n: number) => { setTo(n); list.current?.querySelectorAll<HTMLElement>("[role=option]")[n - 1]?.focus(); };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const next: Record<string, number> = { ArrowDown: Math.min(names.length, to + 1), ArrowUp: Math.max(1, to - 1), Home: 1, End: names.length };
    if (next[e.key] !== undefined) go(next[e.key]!);
    else if (e.key === "Escape" || e.key === "Tab") {
      shut.current();
      if (e.key === "Escape") opener.current?.focus();
    } else return;
    if (e.key !== "Tab") e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div ref={list} className="moss-quiet__menu moss-quiet__steps" data-end="" data-quiet-steps="" onKeyDown={key}>
      <div role="listbox" aria-label={editorText("moss.kit.editor.undoSeveral")} className="moss-quiet__list">
        {names.map((name, i) => (
          <button key={i} type="button" role="option" aria-selected={i < to} tabIndex={-1} className="moss-quiet__row" onPointerEnter={() => setTo(i + 1)} onClick={() => { shut.current(); undo(i + 1); }}><span>{name}</span></button>
        ))}
      </div>
      <p className="moss-quiet__count">{to === 1 ? editorText("moss.kit.editor.undoOne") : editorText("moss.kit.editor.undoSteps", { count: to })}</p>
    </div>
  );
}

/** The name, being written anew: Enter gives it, Escape or a press elsewhere leaves it as it was. */
function NameField({ name, done }: { name: string; done: (name: string | undefined) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const over = useRef(false);
  const end = (value: string | undefined) => { if (over.current) return; over.current = true; done(value); };
  useEffect(() => {
    field.current?.focus();
    field.current?.setSelectionRange(0, stemOf(name).length);
  }, []);
  return <input ref={field} className="moss-quiet__field" aria-label={editorText("moss.kit.editor.name")} defaultValue={name} spellCheck={false} data-quiet-name-field="" onBlur={() => end(undefined)}
    onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.nativeEvent.isComposing) end(e.currentTarget.value);
      else if (e.key === "Escape") end(undefined);
    }} />;
}

function Menu({ label, groups, end, ready, opener, close }: { label: string; groups: QuietTopProps["menu"]; /** Under the strip's right end. */ end?: boolean; ready: boolean; opener: { current: HTMLButtonElement | null }; close: () => void }): ReactNode {
  const menu = useRef<HTMLDivElement>(null);
  const shut = useRef(close);
  shut.current = close;
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    // The canvas takes the press first otherwise.
    const outside = (e: Event) => {
      const at = e.target as Node | null;
      if (at !== null && !menu.current?.contains(at) && !opener.current?.contains(at)) shut.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [opener]);
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const keys: Record<string, number> = { ArrowDown: (at + 1) % rows.length, ArrowUp: at <= 0 ? rows.length - 1 : at - 1, Home: 0, End: rows.length - 1 };
    const to = keys[e.key];
    if (to !== undefined) rows[to]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") {
      shut.current();
      if (e.key === "Escape") opener.current?.focus();
    } else return;
    if (e.key !== "Tab") e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div ref={menu} className="moss-quiet__menu" data-end={end || undefined} role="menu" aria-label={label} onKeyDown={move}>
      {groups.filter((g) => g.length > 0).map((group, i) => (
        <div key={i} role="group" className="moss-quiet__group">
          {group.map((item) => (
            <button key={item.id} type="button" role="menuitem" tabIndex={-1} disabled={!ready} className="moss-quiet__row" {...item.data} onClick={() => { shut.current(); void item.run(); }}>
              <span>{item.label}{item.note !== undefined ? <small>{item.note}</small> : null}</span>
              {item.keys !== undefined ? <kbd>{item.keys}</kbd> : null}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

// Written straight on the page, so its ink is the page's and not the theme's; the menu is the theme's own.
const CSS = `
.moss-quiet { user-select: none; position: absolute; inset: 0 0 auto 0; z-index: 2; display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; padding: 16px; pointer-events: none; font-size: var(--moss-font-size-label, 13px); line-height: 1.35; --quiet-ink: #1f1f1f; --quiet-hover: #0000000d; --quiet-on: #0000001a; --quiet-main: #0a0a0a; --quiet-main-ink: #fff; color: var(--quiet-ink); }
.moss-quiet[hidden] { display: none; }
.moss-quiet[data-ink="light"] { --quiet-ink: #ededed; --quiet-hover: #ffffff17; --quiet-on: #ffffff29; --quiet-main: #f2f2f2; --quiet-main-ink: #0a0a0a; }
.moss-quiet__name, .moss-quiet__acts { display: flex; align-items: center; gap: 4px; min-width: 0; }
.moss-quiet__acts { flex: none; }
.moss-quiet button.moss-quiet__button { pointer-events: auto; display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none; height: 30px; min-width: 30px; padding: 0 6px; border: 0; border-radius: var(--moss-control-toolbar-radius, 8px); background: transparent; color: inherit; font: inherit; white-space: nowrap; cursor: pointer; }
.moss-quiet button.moss-quiet__button:hover:not(:disabled) { background: var(--quiet-hover); }
.moss-quiet button.moss-quiet__button[aria-pressed="true"], .moss-quiet button.moss-quiet__button[aria-expanded="true"] { background: var(--quiet-on); }
.moss-quiet button.moss-quiet__button:disabled { opacity: 0.45; cursor: default; }
.moss-quiet button:focus-visible { outline: var(--moss-focus-ring-width, 1.5px) solid var(--moss-focus-ring-color, #7a7a7a); outline-offset: 1px; }
.moss-quiet button.moss-quiet__file { flex: 0 1 auto; min-width: 0; font-weight: 600; }
.moss-quiet__label { min-width: 0; overflow: hidden; white-space: nowrap; }
.moss-quiet__label[data-cut] { mask-image: linear-gradient(to right, black calc(100% - 24px), transparent); }
.moss-quiet button.moss-quiet__file[hidden] { display: none; }
.moss-quiet input.moss-quiet__field { pointer-events: auto; box-sizing: border-box; height: 30px; width: 220px; min-width: 0; max-width: 100%; padding: 0 8px; border: 1px solid var(--moss-color-hairline, #e8e8e8); border-radius: 8px; background: var(--moss-color-float, #fff); color: var(--moss-color-text, #1f1f1f); font: inherit; font-weight: 600; user-select: text; }
.moss-quiet input.moss-quiet__field::selection { background: #80808059; color: inherit; }
.moss-quiet__dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: currentColor; opacity: 0.6; }
.moss-quiet button.moss-quiet__main, .moss-quiet button.moss-quiet__main[aria-expanded="true"], .moss-quiet button.moss-quiet__main:hover:not(:disabled) { padding: 0 12px; background: var(--quiet-main); color: var(--quiet-main-ink); font-weight: 600; }
.moss-quiet button.moss-quiet__main:hover:not(:disabled) { opacity: 0.86; }
.moss-quiet svg { flex: none; }
.moss-quiet__menu { position: absolute; top: 50px; left: 16px; pointer-events: auto; box-sizing: border-box; width: 232px; max-width: calc(100% - 32px); padding: 6px; border-radius: var(--moss-radius-large, 12px); border: 1px solid var(--moss-color-hairline, #e8e8e8); background: var(--moss-color-float, #fff); color: var(--moss-color-text, #1f1f1f); box-shadow: var(--moss-shadow-float, 0 10px 30px #1c1b2224); }
.moss-quiet__group + .moss-quiet__group { margin-top: 5px; padding-top: 5px; border-top: 1px solid var(--moss-color-hairline, #e8e8e8); }
.moss-quiet button.moss-quiet__row { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; height: 30px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent; color: inherit; font: inherit; text-align: left; white-space: nowrap; cursor: pointer; }
.moss-quiet button.moss-quiet__row:hover:not(:disabled), .moss-quiet button.moss-quiet__row:focus-visible { background: var(--moss-color-hover, #efefef); outline: none; }
.moss-quiet button.moss-quiet__row:has(small) { height: auto; padding: 6px 8px; white-space: normal; }
.moss-quiet__row small { display: block; margin-top: 1px; font-size: var(--moss-font-size-caption, 12px); color: var(--moss-color-text-muted, #6b6b6b); overflow-wrap: anywhere; }
.moss-quiet__list { max-height: 260px; overflow: auto; }
.moss-quiet button.moss-quiet__row[aria-selected="true"] { background: var(--moss-color-hover, #efefef); border-radius: 0; }
.moss-quiet button.moss-quiet__row[aria-selected="true"]:first-child { border-radius: 8px 8px 0 0; }
.moss-quiet__count { margin: 5px 0 0; padding: 7px 8px 3px; border-top: 1px solid var(--moss-color-hairline, #e8e8e8); color: var(--moss-color-text-muted, #6b6b6b); }
.moss-quiet__menu[data-end] { left: auto; right: 16px; }
.moss-quiet__row kbd { font: inherit; color: var(--moss-color-text-muted, #6b6b6b); }
.moss-quiet__note { position: absolute; top: 56px; left: 16px; margin: 0; max-width: calc(100% - 32px); box-sizing: border-box; padding: 7px 11px; border-radius: 10px; background: var(--moss-color-float, #fff); color: var(--moss-color-text, #1f1f1f); box-shadow: var(--moss-shadow-raised, 0 1px 2px #1c1b2214); font-size: var(--moss-font-size-caption, 12px); overflow-wrap: anywhere; }
.moss-quiet__note--error { color: var(--moss-color-danger, #c93c3c); }
.moss-quiet__note[data-busy]:not([data-busy="held"]) { animation: moss-quiet-wait 0.5s steps(1) both; }
.moss-quiet__note[data-passing] { animation: moss-quiet-pass 4s ease-in both; }
@keyframes moss-quiet-pass { 0%, 92% { opacity: 1; visibility: visible; } 100% { opacity: 0; visibility: hidden; } }
@keyframes moss-quiet-wait { from { visibility: hidden; } to { visibility: visible; } }
`;
