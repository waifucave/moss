// The files panel's props. It belongs to a code session: its tree is that session's folder and nothing
// outside it, read from the computer that holds the folder through lane J's API, which lane B's `files`
// calls carry (`files.list(path)` → `FileStat[]`, `files.readText(path)`, `files.grep`). There are no
// mounts: the host lists folders as they open and hands their entries in; the panel never reads a disk.

/** A folder's entry, as `files.list` gives it (B's `FileStat`: `path`, `type`), plus the name shown. */
export interface FileEntry {
  path: string;
  name: string;
  type: "file" | "dir" | "symlink" | "other";
}

/** One `file.open` entry as the panel needs it: its ref (to draw it), its plugin and its fields (`extensions`). */
export interface OpenEntry {
  readonly ref: string;
  readonly pluginId: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface FilesPanelProps {
  /** Every `file.open` entry (plugins that open a file in a panel of their own); the panel offers those naming the open file's extension. */
  openers?: readonly OpenEntry[];
  /** The session's folder, by its tree path (`home/<Computer>/…`): the tree shows it and what's inside it, nothing
   *  more. The computer that holds it serves it over the link (lane J); nothing is mounted. */
  root: string;
  /** Each listed folder's entries, by its path. A folder not here is still to be listed. */
  listing: Readonly<Record<string, readonly FileEntry[]>>;
  /** Folders whose entries couldn't be read. */
  unread?: ReadonlySet<string>;
  /** A folder opened whose entries aren't listed yet: the host lists it. */
  onList?: (path: string) => void;
  /** Folders drawn open at first. */
  initialOpen?: string[];
  /** Open a file in the viewer. */
  onOpen: (path: string) => void;
  /** The open file, as `files.readText` read it. */
  open?: { path: string; text: string; mediaType?: string; failed?: true; /** The read refused the file as not text: only the ways to open it show. */ binary?: true };
  /** Search inside files: a filter that starts with `?` (`files.grep`). */
  onSearch?: (query: string) => void;
  /** What the last search found, shown in place of the tree while the filter still asks for it. */
  matches?: { query: string; items: { path: string; line: number; text: string }[]; truncated?: boolean; /** The search didn't run. */ failed?: true };
}

export interface FilesTitleProps {
  /** The session's folder, as `FilesPanelProps.root`. */
  root: string;
  /** The computer that holds it. */
  computer: string;
  /** What to call it, where the folder's own name says nothing (a chat's). */
  name?: string;
}
