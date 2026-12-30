// The reply-file door (`session.replyFile`, `session.replyFileOpen`): a phone fetches — and the person's own
// app opens, shows in its folder, or asks after — a file a reply listed. Only a file such an entry lists, in a
// conversation the caller may read: the entry is found in that session's own log by its `seq` and `n`, never by
// a path a caller names. The file is checked against the person's read rules and the engine's guarded files
// again when it is used (`refusal`, the same judge the checks at record time used). A file on another computer
// is refused in plain words: it is opened and fetched there. The engine only reads a fetched file (in chunks,
// async); opening hands the real path to the operating system's own opener, and only here, on this computer,
// at the person's own press in their app.
import { execFile } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { REPLY_FILE_SEND_MAX, ReplyFile, STAGE_FILE_CHUNK_BYTES } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { KeptFiles } from "./kept-files";
import { writtenPlace } from "./reply-files";

export interface ReplyFileDoorDeps {
  /** The session's records, oldest first (the host's `history`). */
  history(sessionId: string): readonly { seq: number; type: string; event?: { type: string; [key: string]: unknown } }[];
  mossHome: string;
  userHome: string;
  /** This computer's name in the folder tree. */
  computer: string;
  /** Why THIS session may not read a local path now, or undefined (the daemon's `replyRefusal`). */
  refusal?(sessionId: string, realPath: string): Promise<string | undefined>;
  /** The library's copies of what was sent (`kept-files/`). */
  kept?(): KeptFiles | undefined;
  /** Opens (or reveals) a local file with the OS opener. Test seam; defaults to the platform's. */
  open?(path: string, reveal: boolean): Promise<void>;
}

/** The entry `n` of the event at `seq`, when that event lists files: a finished reply's pictures, or a
 *  `send_file` call's files. Entries are re-read against the protocol (a log may come from elsewhere). */
export function listedFile(deps: ReplyFileDoorDeps, sessionId: string, seq: number, n: number): ReplyFile | undefined {
  for (const r of deps.history(sessionId)) {
    if (r.seq !== seq || r.type !== "driver" || r.event === undefined) continue;
    if (r.event.type !== "assistant_message" && r.event.type !== "reply_files") continue;
    const files = r.event["files"];
    if (!Array.isArray(files)) return undefined;
    for (const f of files) {
      const parsed = ReplyFile.safeParse(f);
      if (parsed.success && parsed.data.n === n) return parsed.data;
    }
    return undefined;
  }
  return undefined;
}

/** Which computer a tree path names (`home/<Computer>/…`, `disk/<Computer>/…`), or undefined for a non-tree path. */
function treeComputer(tree: string): string | undefined {
  const m = /^(?:home|disk)\/([^/]+)/.exec(tree);
  return m?.[1];
}

/** A listed file's real path ON THIS COMPUTER, or undefined when it lives on another (or nowhere nameable):
 *  its written absolute path, or its folder-tree path under this computer's name. */
export function localPathOf(deps: ReplyFileDoorDeps, entry: ReplyFile): string | undefined {
  const wp = entry.written === undefined ? undefined : writtenPlace(entry.written, deps.userHome);
  if (wp !== undefined && "path" in wp) return wp.path;
  const tree = entry.treePath ?? (wp !== undefined && "tree" in wp ? wp.tree : undefined);
  return tree === undefined ? undefined : treeToLocal(deps, tree);
}

/** A folder-tree path on this computer's disk; undefined when it is another computer's. */
export function treeToLocal(deps: Pick<ReplyFileDoorDeps, "computer" | "userHome" | "mossHome">, tree: string): string | undefined {
  const computer = treeComputer(tree);
  if (computer !== undefined && computer.toLowerCase() !== deps.computer.toLowerCase()) return undefined;
  const parts = tree.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === "..")) return undefined;
  if (parts[0] === "home") {
    // home/<This>/… — and `home/<This>/.moss/…` is the MOSS home, wherever it is.
    const rest = parts.slice(2);
    if (rest[0] === ".moss") return join(deps.mossHome, ...rest.slice(1));
    return join(deps.userHome, ...rest);
  }
  if (parts[0] === "disk") {
    const rest = parts.slice(2);
    if (rest.length > 0 && /^[A-Za-z]:$/.test(rest[0]!)) return join(`${rest[0]}\\`, ...rest.slice(1));
    return join("/", ...rest);
  }
  if (parts[0] === "bots") return join(deps.mossHome, "bots", ...parts.slice(1));
  return undefined;
}

export async function checkedLocal(deps: ReplyFileDoorDeps, sessionId: string, entry: ReplyFile): Promise<string> {
  const path = localPathOf(deps, entry);
  if (path === undefined) {
    const tree = entry.treePath;
    const computer = tree === undefined ? undefined : treeComputer(tree);
    throw new ContractError("refused", computer === undefined || computer.toLowerCase() === deps.computer.toLowerCase()
      ? `${entry.name} isn't a file this environment can reach.`
      : `${entry.name} is on ${computer}; open or fetch it there.`);
  }
  if (deps.refusal !== undefined) {
    const why = await deps.refusal(sessionId, path);
    if (why !== undefined) throw new ContractError("refused", `That file can't be read here (${why}).`);
  }
  return path;
}

async function statFile(path: string): Promise<{ size: number } | undefined> {
  try {
    const st = await stat(path);
    return st.isFile() ? { size: st.size } : undefined;
  } catch {
    return undefined;
  }
}

/** One chunk of a listed file for a phone: at most `STAGE_FILE_CHUNK_BYTES`, from `offset`. Only a file an
 *  entry lists, standing `ok` or `unchecked`, at most `REPLY_FILE_SEND_MAX` bytes — checked again now. */
export async function fetchReplyChunk(
  deps: ReplyFileDoorDeps, sessionId: string, seq: number, n: number, offset: number,
): Promise<{ name: string; size: number; dataBase64: string; offset: number; done: boolean }> {
  const entry = listedFile(deps, sessionId, seq, n);
  if (entry === undefined) throw new ContractError("not_found", "no file is listed there");
  if (entry.state === "too_large") throw new ContractError("refused", `${entry.name} is too large to send to a phone.`);
  if (entry.state !== "ok" && entry.state !== "unchecked") throw new ContractError("refused", `${entry.name} can't be fetched.`);
  const path = await checkedLocal(deps, sessionId, entry);
  const st = await statFile(path);
  if (st === undefined) throw new ContractError("not_found", `${entry.name} isn't there any more.`);
  if (st.size > REPLY_FILE_SEND_MAX) throw new ContractError("refused", `${entry.name} is too large to send to a phone.`);
  if (offset > st.size) throw new ContractError("invalid", "that offset is past the end of the file");
  const want = Math.min(STAGE_FILE_CHUNK_BYTES, st.size - offset);
  let data = Buffer.alloc(0);
  if (want > 0) {
    const h = await open(path, "r").catch(() => undefined);
    if (h === undefined) throw new ContractError("not_found", `${entry.name} isn't there any more.`);
    try {
      const buf = Buffer.alloc(want);
      const { bytesRead } = await h.read(buf, 0, want, offset);
      data = buf.subarray(0, bytesRead);
    } finally {
      await h.close();
    }
  }
  const next = offset + data.length;
  return { name: entry.name, size: st.size, dataBase64: data.toString("base64"), offset: next, done: next >= st.size };
}

function execFileAsync(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10_000 }, (err) => (err === null ? resolve() : reject(err)));
  });
}

/** The operating system's own opener for this computer: `open` (macOS, `-R` reveals), `explorer` (Windows,
 *  `/select,` reveals), `xdg-open` (Linux; a reveal opens the folder). Spawned async, argv only. */
export async function osOpen(path: string, reveal: boolean): Promise<void> {
  if (process.platform === "darwin") await execFileAsync("/usr/bin/open", reveal ? ["-R", path] : [path]);
  else if (process.platform === "win32") await execFileAsync("explorer.exe", reveal ? [`/select,${path}`] : [path]);
  else await execFileAsync("xdg-open", [reveal ? dirname(path) : path]);
}

/** The person's app on a listed file: `open` it (or its picture's real file), `reveal` it in its folder, or
 *  `stat` whether it is still there (for a gone file's greyed chip). */
export async function openReplyFile(
  deps: ReplyFileDoorDeps, sessionId: string, seq: number, n: number, action: "open" | "reveal" | "stat",
): Promise<{ name: string; exists?: boolean; size?: number }> {
  const entry = listedFile(deps, sessionId, seq, n);
  if (entry === undefined) throw new ContractError("not_found", "no file is listed there");
  const path = await checkedLocal(deps, sessionId, entry);
  const st = await statFile(path);
  if (action === "stat") {
    return { name: entry.name, exists: st !== undefined, ...(st === undefined ? {} : { size: st.size }) };
  }
  if (st === undefined) throw new ContractError("not_found", `${entry.name} isn't there any more.`);
  try {
    await (deps.open ?? osOpen)(path, action === "reveal");
  } catch {
    throw new ContractError("refused", `MOSS couldn't open ${entry.name} here.`);
  }
  return { name: entry.name, exists: true, size: st.size };
}
