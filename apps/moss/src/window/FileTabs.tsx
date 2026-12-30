import { windowText } from "./window-text";
// Files in the window's top bar: a file pressed in a conversation opens as a tab, and
// fills the page while it is in front; without one in front the page is the chat. Only files stand there, no bots. The files are the window's, whichever bot is.
import { shortName } from "./fileName";
import { useContext, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { kitText, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { fileSign } from "./fileSign";
import { bridge } from "./bridge";
import { dragOf } from "./drags";
import { Catalogue, editing } from "./editor/Deck";
import { L } from "../../../../plugins/moss/plugins/panel/client/library/strings";
import { FileView } from "./SideStrip";
import type { Attachment, ShownFile } from "../shared/view";

const ROUND = 12, FLARE = 14, HIGH = 40;
/** The outline of the tab in front, its foot running out into the page's edge; every curve is Apple's continuous one (corners.ts). `rim`: one
 *  pixel round it. Measured in a box that is `FOOT` wider than the tab on each side and one pixel lower than the page's edge. */
const FOOT = Math.ceil(1.528665 * FLARE);
function outline(rim: 0 | 1): string {
  // How far along the one side and how far from the other, from where the curve leaves the first side to where it meets the second.
  const curve = (r: number): [number, number][] => [[1.528665, 0], [1.08849, 0], [0.868407, 0], [0.631494, 0.07491], [0.372824, 0.16906], [0.16906, 0.372824], [0.07491, 0.631494], [0, 0.868407], [0, 1.08849], [0, 1.528665]].map(([a, b]) => [a! * r, b! * r]);
  const top = 1 - rim, foot = HIGH + 1 - rim, side = FOOT - rim;
  const out = curve(FLARE - rim).map(([a, b]): [number, number] => [side - a, foot - b]);
  const over = curve(ROUND + rim).map(([a, b]): [number, number] => [side + b, top + a]);
  const at = ([x, y]: [number, number], right: boolean): string => `${right ? `calc(100% - ${x.toFixed(2)}px)` : `${x.toFixed(2)}px`} ${y.toFixed(2)}px`;
  const along = (p: [number, number][], right: boolean): string => [0, 3, 6].map((i) => `curve to ${at(p[i + 3]!, right)} with ${at(p[i + 1]!, right)} / ${at(p[i + 2]!, right)}`).join(", ");
  const back = (p: [number, number][]): [number, number][] => [...p].reverse();
  return `shape(from 0px 100%, line to 0px ${foot}px, line to ${at(out[0]!, false)}, ${along(out, false)}, line to ${at(over[0]!, false)}, ${along(over, false)}, line to ${at(back(over)[0]!, true)}, ${along(back(over), true)}, line to ${at(back(out)[0]!, true)}, ${along(back(out), true)}, line to 100% ${foot}px, line to 100% 100%, close)`;
}
const SHAPE = { "--foot": `${FOOT}px`, "--tab-outline": outline(0), "--tab-rim-outline": outline(1) } as CSSProperties;

/** A file a bot sent. */
export type OpenFile = { unsaved?: boolean; /** The person closes it with its changes: its editor lets its copy of them go first. */ closing?: boolean; previewOnly?: boolean; draft?: boolean; key: string; bot: string; name: string; file: Attachment };
export const sentFile = (bot: string, file: Attachment): OpenFile => ({ key: file.library ?? `${bot}/${file.seq}/${file.n}/${file.name}`, bot, name: file.name, file });

export const shownFile = (open: OpenFile): ShownFile => ({ ...open.file, bot: open.bot });

export interface Tabs {
  held(key: string, value: boolean): void;
  preview(key: string): void;
  named(key: string, name: string, library?: string): void;
  files: readonly OpenFile[]; front: OpenFile | undefined; open: (file: OpenFile) => void; show: (key: string | undefined) => void; close: (key: string) => void }
export function useFileTabs(): Tabs {
  const [{ files, at }, set] = useState<{ files: OpenFile[]; at?: string }>({ files: [] });
  const dirty = useRef(new Set<string>());
  /** What closes a tab whose editor was told, once it holds nothing any more or a second is up. */
  const leaving = useRef(new Map<string, () => void>());
  const preview = useCallback((key: string) => set(s => ({ ...s, files: s.files.map(f => f.key === key ? { ...f, previewOnly: true } : f) })), []);
  const held = useCallback((key: string, value: boolean) => {
    if (dirty.current.has(key) === value) return;
    if (value) dirty.current.add(key); else dirty.current.delete(key);
    set(s => ({ ...s, files: s.files.map(f => f.key === key ? { ...f, unsaved: value } : f) }));
    if (!value) leaving.current.get(key)?.();
  }, []);
  const named = useCallback((key: string, name: string, library?: string) => set(s => ({
    ...s, files: s.files.map(f => {
      if (f.key !== key) return f;
      const own = f.file.library?.match(/^p\.[^/]+\//)?.[0];
      const id = library ?? (own ? own + name : f.file.library);
      return { ...f, name, draft: !id && f.draft, file: { ...f.file, name, library: id } };
    }),
  })), []);
  const open = useCallback((file: OpenFile) => set(s => {
    const found = s.files.find(f => f.key === file.key || (file.file.library && f.file.library === file.file.library));
    return found ? { ...s, at: found.key } : { files: [...s.files, file], at: file.key };
  }), []);
  const show = useCallback((key: string | undefined) => set((s) => (s.at === key ? s : key === undefined ? { files: s.files } : { files: s.files, at: key })), []);
  // The one before a closed tab comes to the front, the chat before the first.
  const close = useCallback((key: string) => {
    if (leaving.current.has(key)) return;
    const gone = () => set((s) => {
      const i = s.files.findIndex((f) => f.key === key), left = s.files.filter((f) => f.key !== key), before = s.files[i - 1]?.key;
      return s.at !== key ? { ...s, files: left } : before === undefined ? { files: left } : { files: left, at: before };
    });
    if (!dirty.current.has(key)) return gone();
    if (!window.confirm(windowText("moss.bots.editor.discard"))) return;
    const done = () => {
      if (!leaving.current.delete(key)) return;
      clearTimeout(late);
      dirty.current.delete(key);
      gone();
    };
    const late = setTimeout(done, 1_000);
    leaving.current.set(key, done);
    set(s => ({ ...s, files: s.files.map(f => f.key === key ? { ...f, closing: true } : f) }));
  }, []);
  return { held, named, preview, files, front: files.find((f) => f.key === at), open, show, close };
}

export function FileTabs({ tabs }: { tabs: Tabs }) {
  const row = useRef<HTMLDivElement>(null), front = tabs.front?.key;
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    // Keep both flared ends clear of the fades. Scroll just this row, including when a caption change narrows it.
    const reveal = () => {
      const current = el.querySelector<HTMLElement>(".top-tab[data-front]");
      if (!current || !el.clientWidth) return;
      const tab = current.getBoundingClientRect(), box = el.getBoundingClientRect();
      if (tab.right + FOOT > box.right) el.scrollLeft += Math.ceil(tab.right + FOOT - box.right);
      else if (tab.left - FOOT < box.left) el.scrollLeft -= Math.ceil(box.left - tab.left + FOOT);
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [front, tabs.files.length]);
  if (tabs.files.length === 0) return null;
  return (
    <div className="top-tabs" role="tablist" aria-label={windowText("moss.bots.openFiles")} ref={row} style={SHAPE} onWheel={(event) => {
      if (!event.ctrlKey && !event.shiftKey && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
    }}>
      {tabs.files.map((file) => { const { key, name } = file; return (
        <div key={key} className="top-tab" data-unsaved={file.unsaved || undefined} data-file={key === front ? JSON.stringify(shownFile(file)) : undefined} data-front={key === front || undefined} title={name} {...dragOf(shownFile(file))} onAuxClick={(e) => { if (e.button === 1) tabs.close(key); }}>
          {/* A press on the one in front goes back to the chat. */}
          <button type="button" role="tab" className="top-tab__show" aria-label={name} aria-description={file.unsaved ? kitText("moss.kit.editor.dirty") : undefined} aria-selected={key === front} onClick={() => tabs.show(key === front ? undefined : key)}>{fileSign(name, 20)}<span className="top-tab__name" dir="auto">{shortName(name)}</span></button>
          <button type="button" className="top-tab__close" aria-label={windowText("moss.bots.named.closeNamed", { name })} title={windowText("moss.bots.close")} onClick={() => tabs.close(key)}><MossIcon name="close" size={20} /></button>
        </div>); })}
    </div>
  );
}


/** The file in front, as large as the page. */
export function FilePage({ open, corner, strip }: { open: OpenFile; /** The bell and the strip's button. */ corner?: ReactNode; /** The cards of other bots that wait. */ strip?: ReactNode }) {
  const [failed, setFailed] = useState<string>();
  const [paged, setPaged] = useState(false), [source, setSource] = useState(false);
  const catalog = useContext(Catalogue);
  const file = shownFile(open), { bot, seq, n } = file;
  const act = bridge().openShown !== undefined ? (action: "open" | "reveal") => bridge().openShown!(file, action)
    : seq !== undefined && n !== undefined && bridge().openReplyFile !== undefined ? (action: "open" | "reveal") => bridge().openReplyFile!(bot, seq, n, action) : undefined;
  const press = (action: "open" | "reveal"): void => void act?.(action).then((r) => setFailed(r.ok ? undefined : r.why ?? windowText("moss.bots.filesMoved")), () => setFailed(windowText("moss.bots.filesMoved")));
  return (
    <main className="file-page" aria-label={open.name}>
      {corner !== undefined ? <div className="conversation__actions">{corner}</div> : null}
      {strip}
      {!editing(open, catalog) && <FileView key={open.key} bare bot={open.bot} file={open.file} source={source} onPage={setPaged} />}
      {editing(open, catalog) || act === undefined ? null : <div className="file-page__does">
        {paged ? <button type="button" className="round-button" aria-label={L.source} title={L.source} aria-pressed={source} onClick={() => setSource((on) => !on)}><MossIcon name="code" size={20} /></button> : null}
        <button type="button" className="round-button" aria-label={windowText("moss.bots.openInItsOwnApp")} title={windowText("moss.bots.openInItsOwnApp")} onClick={() => press("open")}><MossIcon name="open" size={20} /></button>
        <button type="button" className="round-button" aria-label={windowText("moss.bots.showInFolder")} title={windowText("moss.bots.showInFolder")} onClick={() => press("reveal")}><MossIcon name="folder" size={20} /></button>
        {failed !== undefined ? <p role="alert">{failed}</p> : null}
      </div>}
    </main>
  );
}
