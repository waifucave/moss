// The files panel, a code session's only: the open file on the left (or a note saying how to open one),
// and on the right the session's folder as a tree under a filter box. Nothing outside that folder shows.
// A filter narrows the tree to matching names among the folders listed so far; one that starts with `?`
// searches inside files instead. It fills `panel` keyed `files`; `FilesTitle` goes in the panel's header
// and names the folder and its computer.
//
// The tree is a real tree for the keyboard: one item takes Tab, the arrows move through what shows,
// Right opens a folder (or steps into it), Left closes it (or steps out to its folder), Home and End
// go to the ends. A listing that loops back on itself (a link to a folder above) draws each folder
// once. Names and the file's lines show hidden characters (bidi controls, zero-width ones) as marks.
import { MossIcon, Spot, useKept, useSpotEntries } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { useDropWhole } from "./drop-whole";
import { visiblePaths } from "./filter";
import { hasHidden, ShowHidden } from "./hidden";
import { S } from "./strings";
import type { FileEntry, FilesPanelProps, FilesTitleProps, OpenEntry } from "./types";

const Icon = ({ kind, open }: { kind: "dir" | "file"; open?: boolean }) => {
  if (kind === "file") return <MossIcon name="file" className="cl-files-icon" size={14} />;
  return <MossIcon name={open ? "chevron-down" : "chevron-right"} className="cl-files-icon" size={14} />;
};

/** The last part of a path, either separator. */
export const folderName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** The panel's header: the session's folder and the computer that holds it. */
export function FilesTitle({ root, computer, name = folderName(root) }: FilesTitleProps) {
  // The computer's name drops whole before the folder's name is cut (its full name stays in the label).
  const row = useRef<HTMLDivElement>(null);
  useDropWhole(row, ".cl-files-title__name", `${root}|${computer}`);
  return (
    <div className="cl-files-title" ref={row} title={`${root} · ${S.on(computer)}`} aria-label={S.title(name, computer)}>
      <MossIcon name="folder" className="cl-files-icon" size={14} />
      <span className="cl-files-title__name">
        <ShowHidden text={name} />
      </span>
      <span className="cl-files-title__computer" data-drop-order="1">{S.on(computer)}</span>
    </div>
  );
}

/** Folders first. Git's own store (`.git`, a file in a worktree) is no part of the person's project and isn't shown; other dot files are. */
function sortEntries(entries: readonly FileEntry[]): FileEntry[] {
  return entries.filter((e) => e.name !== ".git").sort((a, b) => ((a.type === "dir") === (b.type === "dir") ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
}

/** One row the tree shows, in order, with what the keyboard needs to move from it. */
interface Shown {
  entry: FileEntry;
  depth: number;
  open: boolean;
  /** The folder it sits in, `undefined` at the top. */
  parent: string | undefined;
  /** Not an entry: the line that says a folder is still being listed. */
  listing?: true;
}

/** A file's preview: the part that fills `file.preview` for its media type draws it; with none, a note says so. */
function Preview({ path, mediaType, openers }: { path: string; mediaType: string; openers: readonly OpenEntry[] | undefined }): ReactElement {
  const { entries } = useSpotEntries("file.preview", mediaType);
  const opening = openersFor(path, openers);
  const previewers = new Set(entries.map((e) => e.pluginId));
  return (
    <div className="cl-files__file">
      <div className="cl-files__path">
        <ShowHidden text={path} />
      </div>
      <div className="cl-files__preview" role="group" aria-label={S.preview(path)}>
        {entries.length > 0 ? <Spot name="file.preview" spotKey={mediaType} props={{ path, mediaType }} /> : <p className="cl-files__empty-text">{S.noPreview(mediaType)}</p>}
        <OpenRows path={path} skip={previewers} entries={opening} />
      </div>
    </div>
  );
}

/** The lower-case extension a file's name has, without the dot; "" for none (a dot-file such as `.env` has none). */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The `file.open` entries that name this file's extension (each entry lists the extensions it opens). */
export function openersFor(path: string, all: readonly OpenEntry[] | undefined): readonly OpenEntry[] {
  const ext = extensionOf(path);
  return ext === "" || all === undefined ? [] : all.filter((e) => Array.isArray(e.fields.extensions) && e.fields.extensions.includes(ext));
}

/** The `file.open` entries for this file's extension, one row each: the entry's component draws "Open in <its panel's title>"
 *  and opens the panel with the file. `skip` holds the plugins whose own preview of this file already carries that button. */
function OpenRows({ path, skip, entries }: { path: string; skip?: ReadonlySet<string>; entries: readonly OpenEntry[] }): ReactElement | null {
  const rows = entries.filter((e) => !skip?.has(e.pluginId));
  if (rows.length === 0) return null;
  const extension = extensionOf(path);
  return (
    <div className="cl-files__open" role="group" aria-label={S.openWith(path)}>
      {rows.map((e) => (
        <div key={e.ref} className="cl-files__open-row" data-open-with={e.ref}>
          <Spot name="file.open" entry={e.ref} props={{ path, extension }} />
        </div>
      ))}
    </div>
  );
}

/** A file read as text. Where a plugin offers to open its extension: a file the read refused as not text (`binary`) shows only the way
 *  in (alone, or the list, where a preview would be), a text one shows it above its lines. */
function TextFile({ open, entries, children }: { open: { path: string; text: string; binary?: true }; entries: readonly OpenEntry[]; children: ReactElement }): ReactElement {
  if (entries.length === 0) return children;
  if (open.binary !== true) return <>{<OpenRows path={open.path} entries={entries} />}{children}</>;
  return (
    <div className="cl-files__file">
      <div className="cl-files__path">
        <ShowHidden text={open.path} />
      </div>
      <div className="cl-files__preview">
        <OpenRows path={open.path} entries={entries} />
      </div>
    </div>
  );
}

export function FilesPanel({ openers, root, listing, unread, onList, initialOpen, onOpen, open, onSearch, matches }: FilesPanelProps) {
  // The filter and the open folders are the user's place: kept across a reload of the window's document (a plugin with its own
  // layer installed loads it again), per root. An unmount (the panel closed) drops them, as plain state would.
  const [filter, setFilter] = useKept<string>(`files.filter:${root}`, "");
  const [openKept, setOpenKept] = useKept<string[]>(`files.open:${root}`, () => [...(initialOpen ?? [])]);
  const expanded = useMemo<ReadonlySet<string>>(() => new Set(openKept), [openKept]);
  const setExpanded = (change: (prev: ReadonlySet<string>) => Set<string>) => setOpenKept((prev) => [...change(new Set(prev))]);
  // A folder kept open has no listing in a document just loaded: it is listed again, once.
  const relisted = useRef(false);
  useEffect(() => {
    if (relisted.current) return;
    relisted.current = true;
    for (const path of openKept) if (listing[path] === undefined && path !== root) onList?.(path);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [current, setCurrent] = useState<string | undefined>(undefined);
  const tree = useRef<HTMLUListElement>(null);
  const visible = visiblePaths(root, listing, filter);

  const setOpen = (entry: FileEntry, to: boolean) => {
    if (expanded.has(entry.path) === to) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (to) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
    if (to && listing[entry.path] === undefined) onList?.(entry.path);
  };

  // What shows, top to bottom. Each folder is drawn once, even if a listing loops back to it.
  const shown: Shown[] = [];
  const walk = (folder: string, depth: number, parent: string | undefined, seen: ReadonlySet<string>) => {
    const entries = listing[folder];
    if (entries === undefined) {
      shown.push({ entry: { path: `${folder}\0listing`, name: unread?.has(folder) ? S.unreadFolder : S.loading, type: "other" }, depth, open: false, parent, listing: true });
      return;
    }
    const inside = new Set(seen).add(folder);
    for (const entry of sortEntries(entries)) {
      if (visible && !visible.has(entry.path)) continue;
      const isDir = entry.type === "dir";
      const looped = isDir && inside.has(entry.path);
      const isOpen = isDir && !looped && (expanded.has(entry.path) || visible !== undefined);
      shown.push({ entry, depth, open: isOpen, parent });
      if (isOpen) walk(entry.path, depth + 1, entry.path, inside);
    }
  };
  walk(root, 0, undefined, new Set());
  const items = shown.filter((s) => !s.listing);
  const focusable = items.some((s) => s.entry.path === current) ? current : (items.find((s) => s.entry.path === open?.path) ?? items[0])?.entry.path;

  const focusItem = (path: string | undefined) => {
    if (!path) return;
    setCurrent(path);
    const el = [...(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])].find((i) => i.dataset.path === path);
    el?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, item: Shown) => {
    const at = items.indexOf(item);
    const isDir = item.entry.type === "dir";
    let to: string | undefined;
    switch (e.key) {
      case "ArrowDown":
        to = items[at + 1]?.entry.path;
        break;
      case "ArrowUp":
        to = items[at - 1]?.entry.path;
        break;
      case "Home":
        to = items[0]?.entry.path;
        break;
      case "End":
        to = items[items.length - 1]?.entry.path;
        break;
      case "ArrowRight":
        if (isDir && !item.open) setOpen(item.entry, true);
        else if (isDir) to = items[at + 1]?.parent === item.entry.path ? items[at + 1]?.entry.path : undefined;
        break;
      case "ArrowLeft":
        if (isDir && item.open) setOpen(item.entry, false);
        else to = item.parent;
        break;
      default:
        return;
    }
    e.preventDefault();
    focusItem(to);
  };

  const rows: ReactElement[] = shown.map((item) => {
    const { entry, depth } = item;
    const pad = { paddingLeft: 12 + depth * 16 };
    if (item.listing) {
      return (
        <li key={entry.path} className="cl-files__loading" style={pad} role="none">
          {entry.name}
        </li>
      );
    }
    const isDir = entry.type === "dir";
    return (
      <li key={entry.path} role="none">
        <button
          type="button"
          role="treeitem"
          aria-level={depth + 1}
          aria-expanded={isDir ? item.open : undefined}
          aria-selected={open?.path === entry.path}
          tabIndex={entry.path === focusable ? 0 : -1}
          data-path={entry.path}
          className="cl-files__row"
          data-type={entry.type}
          style={pad}
          title={entry.path}
          onFocus={() => setCurrent(entry.path)}
          onKeyDown={(e) => onKeyDown(e, item)}
          onClick={() => (isDir ? setOpen(entry, !item.open) : onOpen(entry.path))}
        >
          <Icon kind={isDir ? "dir" : "file"} open={item.open} />
          <span className="cl-files__name">
            <ShowHidden text={entry.name} />
          </span>
        </button>
      </li>
    );
  });

  const lines = open ? open.text.split("\n") : [];
  return (
    <div className="cl-files">
      <div className="cl-files__viewer">
        {open?.mediaType !== undefined ? (
          <Preview path={open.path} mediaType={open.mediaType} openers={openers} />
        ) : open?.failed ? (
          <div className="cl-files__file">
            <div className="cl-files__path"><ShowHidden text={open.path} /></div>
            <div className="cl-files__empty">
              <p role="status">{S.failed}</p>
              <button type="button" className="cl-files__retry" onClick={() => onOpen(open.path)}>{S.retry}</button>
            </div>
          </div>
        ) : open ? (
          <TextFile open={open} entries={openersFor(open.path, openers)}>
          <div className="cl-files__file">
            <div className="cl-files__path">
              <ShowHidden text={open.path} />
              {hasHidden(open.text) && <span className="cl-files__warning">{S.hiddenWarning}</span>}
            </div>
            <pre className="cl-files__code" aria-label={S.viewer(open.path)} tabIndex={0}>
              {lines.map((line, i) => (
                <span key={i} className="cl-files__line">
                  <span className="cl-files__num" aria-hidden="true">
                    {i + 1}
                  </span>
                  <ShowHidden text={line} />
                  {"\n"}
                </span>
              ))}
            </pre>
          </div>
          </TextFile>
        ) : (
          <div className="cl-files__empty">
            <MossIcon name="folder" className="cl-files-icon" size={18} />
            <p className="cl-files__empty-title">{S.emptyTitle}</p>
            <p className="cl-files__empty-text">{S.emptyText}</p>
          </div>
        )}
      </div>
      <div className="cl-files__side">
        <label className="cl-files__filter">
          <MossIcon name="search" className="cl-files-icon" size={14} />
          <input
            className="cl-files__filter-input"
            type="search"
            value={filter}
            placeholder={S.filterHint}
            aria-label={S.filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              // Not the Return that ends a Japanese or Chinese word's conversion.
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && filter.trim().startsWith("?") && onSearch) {
                e.preventDefault();
                onSearch(filter.trim().slice(1).trim());
              }
            }}
          />
        </label>
        {matches && filter.trim().startsWith("?") && filter.trim().slice(1).trim() === matches.query ? (
          <ul className="cl-files__matches" aria-label={S.matches(matches.query)}>
            {matches.items.length === 0 && <li className="cl-files__loading" role={matches.failed ? "status" : undefined}>{matches.failed ? S.searchFailed : S.noInside(matches.query)}</li>}
            {matches.items.map((m) => {
              const rel = m.path.startsWith(`${root}/`) ? m.path.slice(root.length + 1) : m.path;
              return (
                <li key={`${m.path}:${m.line}`}>
                  <button type="button" className="cl-files__match" aria-label={S.match(rel, m.line)} onClick={() => onOpen(m.path)}>
                    <span className="cl-files__match-where">
                      <ShowHidden text={rel} />:{m.line}
                    </span>
                    <span className="cl-files__match-text">
                      <ShowHidden text={m.text.trim()} />
                    </span>
                  </button>
                </li>
              );
            })}
            {matches.truncated && <li className="cl-files__loading">{S.truncated}</li>}
          </ul>
        ) : (
          <ul className="cl-files__tree" role="tree" aria-label={S.tree} ref={tree}>
            {rows.length > 0 ? rows : <li className="cl-files__loading">{S.noMatch}</li>}
          </ul>
        )}
      </div>
    </div>
  );
}
