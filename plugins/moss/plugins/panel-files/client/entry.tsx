// The files on the runtime: the `panel` entry keyed `files`, for coding sessions only (`when.session: "coding"`). It
// shows the session's folder (its `root`, a tree path) and nothing outside it, through the plugin API's `files`: the
// computer that holds the folder serves it over the link, behind its own fence (lane J's `filesApiRoutes`; no mounts).
// Folders are listed as they open, a file is read when it opens, and `?word` searches inside files. It watches the
// folder (J's `filesWatch`): a change lists the folders it touched again and reads the open file again, and a resync
// lists every folder shown. The folder's name and its computer sit in the panel's header row.
import type { FilesWithWatch } from "./local";
import { usePluginApi, useSpotEntries, useTabTitle } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { previewTypeOf } from "./media";
import { CommandOutput } from "./CommandOutput";
import { FilesPanel, FilesTitle, openersFor } from "./FilesPanel";
import { S } from "./strings";
import type { FileEntry, FilesPanelProps, FilesTitleProps } from "./types";

export interface FilesEntryProps {
  /** One saved stream, opened in its own tab without the folder tree. */
  outputId?: string;
  session?: string;
  header?: HTMLElement | null;
  /** A file to show, by its tree path (opened from the session's changes); `n` counts the asks. */
  openFile?: { path: string; n: number };
  /** The window keeps the selection when the panel is put away, never the file's contents. */
  onSelectedFile?: (path: string) => void;
}

function Header({ slot, children }: { slot: HTMLElement | null | undefined; children: ReactNode }) {
  return slot ? createPortal(<div className="cl-panel__head-own">{children}</div>, slot) : null;
}

const nameOf = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** Whether `path` is `root` or inside it: nothing outside the session's folder is listed or read. */
export const inside = (root: string, path: string) => path === root || path.startsWith(`${root.replace(/\/+$/, "")}/`);

export function FilesEntry({ props }: { props: FilesEntryProps }) {
  if (props.outputId) return <CommandOutput key={props.outputId} id={props.outputId} />;
  return <SessionFiles key={props.session} props={props} />;
}

function SessionFiles({ props }: { props: FilesEntryProps }) {
  const api = usePluginApi();
  const files = api.files as FilesWithWatch | undefined;
  const { entries: openers } = useSpotEntries("file.open");
  const [where, setWhere] = useState<FilesTitleProps | undefined>(undefined);
  const [listing, setListing] = useState<Record<string, FileEntry[]>>({});
  const [open, setOpen] = useState<FilesPanelProps["open"]>();
  // Folders never listed because the read failed: said in place of the wait.
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const selection = useRef(0);
  const [matches, setMatches] = useState<FilesPanelProps["matches"]>(undefined);

  const list = (path: string) => {
    if (!files || !where || !inside(where.root, path)) return;
    const failed = (to: boolean) => setUnread((u) => (u.has(path) === to ? u : new Set(to ? [...u, path] : [...u].filter((p) => p !== path))));
    failed(false);
    files.list(path).then(
      (stats) => setListing((l) => ({ ...l, [path]: stats.filter((s) => inside(where.root, s.path)).map((s) => ({ path: s.path, name: nameOf(s.path), type: s.type })) })),
      () => failed(true),
    );
  };

  useEffect(() => {
    if (!props.session || !api.sessions?.get) return;
    let live = true;
    api.sessions.get(props.session).then(
      (s) => live && s.root && setWhere({ root: s.root, computer: s.computer, ...(s.chat === undefined ? {} : { name: S.chatFiles }) }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, props.session]);

  useEffect(() => {
    if (where) list(where.root);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [where?.root]);

  // What the agent and the user change shows as it happens.
  const shown = useRef<{ listed: string[]; open?: string }>({ listed: [] });
  shown.current = { listed: [...Object.keys(listing), ...unread], ...(open ? { open: open.path } : {}) };
  useEffect(() => {
    if (!files?.watch || !where) return;
    let stop: (() => void) | undefined;
    let live = true;
    const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
    const result = files.watch(where.root, (e) => {
      const { listed, open: openPath } = shown.current;
      const touched = e.type === "resync" ? listed : [...new Set(e.paths.flatMap((p) => [p, parent(p)]))].filter((p) => listed.includes(p));
      for (const folder of touched) list(folder);
      if (openPath && previewTypeOf(openPath) === undefined && (e.type === "resync" || e.paths.includes(openPath))) {
        const n = selection.current;
        files.readText(openPath).then((text) => { if (live && selection.current === n) setOpen((v) => v?.path === openPath ? { path: openPath, text } : v); }, () => undefined);
      }
    });
    void Promise.resolve(result).then((u) => (live ? (stop = u) : u()));
    return () => {
      live = false;
      stop?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, where?.root]);

  const openPath = (path: string) => {
    if (!files || !where || !inside(where.root, path)) return;
    const n = ++selection.current;
    // A file with a known media type goes to the `file.preview` spot (no text read); any other file is read as text.
    const mediaType = previewTypeOf(path);
    if (mediaType !== undefined) setOpen({ path, text: "", mediaType });
    // A file the read refuses as not text opens only where a plugin offers to open its extension (`file.open`): its ways in show.
    else files.readText(path).then((text) => { if (selection.current === n) setOpen({ path, text }); }, () => {
      if (selection.current === n) setOpen(openersFor(path, openers).length > 0 ? { path, text: "", binary: true } : { path, text: "", failed: true });
    });
  };
  useEffect(() => {
    if (where && props.openFile) openPath(props.openFile.path);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [where?.root, props.openFile?.n ?? 0]);

  // The tab is titled with the file open in it; with none, the panel's own name.
  useTabTitle(open !== undefined ? nameOf(open.path) : undefined);

  if (!where) return null;
  return (
    <>
      <Header slot={props.header}>
        <FilesTitle {...where} />
      </Header>
      <FilesPanel
        root={where.root}
        openers={openers}
        listing={listing}
        unread={unread}
        onList={list}
        onOpen={(path) => { openPath(path); props.onSelectedFile?.(path); }}
        {...(open ? { open } : {})}
        onSearch={(query) =>
          void files?.grep(query, { cwd: where.root, limit: 200 }).then(
            (r) => setMatches({ query, items: r.matches.filter((m) => inside(where.root, m.path)), ...(r.truncated ? { truncated: true } : {}) }),
            () => setMatches({ query, items: [], failed: true }),
          )
        }
        {...(matches ? { matches } : {})}
      />
    </>
  );
}
