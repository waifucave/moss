// The diff panel's props: a session's changes, base against a target (the working tree by default),
// per file, read from the folder tree (`files`) by the host.

export interface DiffLine {
  kind: "context" | "add" | "del";
  /** Line numbers on the base side and the target side. */
  old?: number;
  new?: number;
  text: string;
}

export interface DiffHunk {
  /** `@@ -12,7 +12,9 @@ function name`. */
  header: string;
  lines: DiffLine[];
}

export interface DiffFile {
  /** The path inside the project. */
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  /** A rename's old path. */
  from?: string;
  added: number;
  removed: number;
  hunks?: DiffHunk[];
  /** Too big to draw here; it opens in the editor instead. */
  tooLarge?: boolean;
  binary?: boolean;
  /** Said beside its name when its lines aren't all here (one turn's: they weren't kept). */
  note?: string;
  /** Changes whenever the file's changes do. */
  mark?: string;
  /** The person marked these very changes as seen. */
  seen?: boolean;
}

export type DiffLayout = "unified" | "split";

export interface DiffPanelProps {
  files: DiffFile[];
  layout: DiffLayout;
  /** Files drawn open at first. */
  initialOpen?: string[];
  /** The file scrolled to when the panel is drawn. */
  inSight?: string;
  /** The file picked from the list in the head: it opens and comes into sight. A new object for each pick. */
  goTo?: { path: string };
  /** A line above the list: files asked for that aren't among the changes. */
  without?: string;
  /** Open the file itself (in the files panel or an editor). */
  onOpenFile?: (path: string) => void;
  /** Marks a file's changes as seen, or takes that back. */
  onSeen?: (file: DiffFile, seen: boolean) => void;
  /** Unchanged lines of a file, by their numbers on the new side: what unfolds between the changes. */
  readLines?: (path: string, from: number, to: number) => Promise<{ lines: string[]; total: number }>;
  /** A line above the list, such as why large files start folded. */
  notice?: string;
}

export interface DiffTitleProps {
  base: string;
  /** Other branches to compare with. */
  bases?: string[];
  onBase?: (base: string) => void;
  target: string;
  /** Other targets to compare against: the last commit, a branch. */
  targets?: string[];
  onTarget?: (target: string) => void;
  /** What the comparison is of, in its tooltip. */
  what?: string;
}
