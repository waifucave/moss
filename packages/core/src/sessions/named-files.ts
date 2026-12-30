// A file named in a coding session's conversation, wherever it lies: on this computer, on the one the session moved from, or on
// the one that keeps it now.
//
// * A path is its computer's. Which one a name was written on follows from its place in the conversation and from the session's
//   moves (`Moved`), so a path that happens to exist here too is never taken for it.
// * What went along in a move is opened as the session has it now; what stayed behind, where it lies.
// * Another computer is asked by the name's place in the conversation, not for a path of the asker's: it finds the name in its own
//   copy, judges the file by its own read rules, and only then answers. Nothing is copied before the person opens it.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readdir, realpath, rename, rm, stat, statfs, utimes } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { cleanFileName, receivedRootOf, refusedKind } from "../bots/staged-files";
import { awayWords } from "../links/away";
import { ContractError } from "../contracts/common";
import { ReplyFile } from "@waifucave/moss-protocol";
import type { Kept, Where } from "./kept-files";
import { listedFile, osOpen, treeToLocal, type ReplyFileDoorDeps } from "./reply-file-door";
import { outdirPath } from "./outdir";
import { heldNow } from "../computers/held-files";
import { smallPreview } from "./picture-previews";
import { ownFile } from "./library/own";
import { writtenPlace } from "./reply-files";

const Disk = z.string().min(1).max(4_096);
const Pair = z.object({ was: Disk, now: Disk });
/** One move of a session: from the record `at` on it is on `to`. The folder and home as each computer has them, and where else
 *  what went along lies now (the longest that fits counts). */
export const Moved = z.object({ from: z.string().min(1).max(200), to: z.string().min(1).max(200), at: z.number().int().nonnegative(), root: Pair, home: Pair, places: z.array(Pair).max(1_200) });
export type Moved = z.infer<typeof Moved>;
export const MOVES_KEPT = 20;

/** A name in the conversation: a listed file by its entry, or a path as it is written there; or a file of the session's outputs folder; or, with no session (`OWN` in its place), one of the person's own files in the library. */
export type Named = { seq: number; n: number } | { path: string } | { output: string } | { own: string; on: string } | { /** One the library keeps, whose conversation is gone. */ kept: string };
export const OWN = "own";
export const KEPT = "kept";
export const FileAsk = z.object({
  id: z.string().min(1).max(256), name: z.union([z.object({ seq: z.number().int().nonnegative(), n: z.number().int().min(1).max(20) }), z.object({ path: Disk }), z.object({ output: z.string().min(1).max(255) }), z.object({ own: z.string().min(1).max(255), on: z.string().min(1).max(200) })]),
  /** A picture's small preview with it. */
  preview: z.literal(true).optional(),
  /** From this byte on; absent, only what it is. */
  offset: z.number().int().nonnegative().optional(), max: z.number().int().min(1).max(3 * 1024 * 1024).optional(),
});
export type FileAsk = z.infer<typeof FileAsk>;
export const FileAnswer = z.object({ exists: z.boolean(), /** It is a folder: named, never sent. */ folder: z.literal(true).optional(), size: z.number().int().nonnegative().optional(), changedAt: z.number().optional(), dataBase64: z.string().max(5 * 1024 * 1024).optional(), preview: z.string().max(400_000).optional() });
export type FileAnswer = z.infer<typeof FileAnswer>;

export interface NamedFilesDeps extends ReplyFileDoorDeps {
  /** The folder of the person's own library files here. */
  own?: string;
  session(id: string): { computer: string; root?: string; moved?: readonly Moved[] } | undefined;
  /** Asks `computer` about the same name in its copy of the session. */
  ask(computer: string, q: FileAsk): Promise<unknown>;
  /** Whether it was one of the person's environments and isn't any more. */
  out?(computer: string): boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const slashes = (p: string) => p.replace(/\\/g, "/");
const isDisk = (p: string) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);
const under = (dir: string, rel: string) => `${dir.replace(/[\\/]+$/, "")}${dir.includes("\\") ? "\\" : "/"}${dir.includes("\\") ? rel.replace(/\//g, "\\") : slashes(rel)}`;

/** Where `path` went in this move, if it went along. */
function went(m: Moved, path: string): string | undefined {
  const fold = (p: string) => (/^[A-Za-z]:/.test(p) ? slashes(p).toLowerCase() : slashes(p));
  let best: { was: string; now: string } | undefined;
  for (const p of [m.root, ...m.places]) {
    const was = fold(p.was).replace(/\/+$/, ""), at = fold(path);
    if ((at === was || at.startsWith(`${was}/`)) && (best === undefined || p.was.length > best.was.length)) best = p;
  }
  if (best === undefined) return undefined;
  const rel = slashes(path).slice(slashes(best.was).replace(/\/+$/, "").length + 1);
  return rel === "" ? best.now : under(best.now, rel);
}

export interface Place { computer: string; path: string; /** `path` is a name in the session's outputs folder there. */ output?: true; /** A name in the folder of the person's own library files there. */ own?: true }

/** Where a name written at `seq` may lie, the session's own place first, then where it stayed. */
export function placesOf(s: { computer: string; moved?: readonly Moved[] }, seq: number, written: string, on?: string): Place[] {
  const moved = s.moved ?? [];
  let k = moved.findIndex((m) => seq < m.at);
  if (k < 0) k = moved.length;
  const stay = moved[k]?.from ?? s.computer;
  if (on !== undefined && !same(on, stay)) return [{ computer: on, path: written }];
  const places: Place[] = [{ computer: stay, path: written }];
  let at = written;
  for (const m of moved.slice(k)) {
    const tree = /^home\/[^/]+(?:\/(.*))?$/s.exec(at);
    if (at.startsWith("~/")) at = under(m.home.was, at.slice(2));
    else if (tree !== null) at = under(m.home.was, tree[1] ?? "");
    else if (!isDisk(at)) at = under(m.root.was, at);
    const now = went(m, at);
    if (now === undefined) break;
    places.unshift({ computer: m.to, path: now });
    at = now;
  }
  return places;
}

/** A path as a reply's link or its running words have it, as it may lie on a disk, the likeliest first: as it is written, without the line it
 *  points at (`shell.ts:12`, `shell.ts#L12`), out of a `file:` address, and with its `%20`s read. */
export function spellings(written: string): string[] {
  const out = new Set<string>();
  const add = (p: string) => { if (p === "") return; out.add(p); const bare = p.replace(/(?:#L\d+(?:[-:]L?\d+)?|:\d+(?:[:-]\d+)?)$/i, ""); if (bare !== "") out.add(bare); };
  const file = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(written)?.[1];
  const read = (p: string) => { try { return decodeURIComponent(p); } catch { return p; } };
  if (file !== undefined) add(read(file).replace(/^\/(?=[A-Za-z]:)/, ""));
  else { add(written); if (/%[0-9a-f]{2}/i.test(written)) add(read(written)); }
  return [...out].slice(0, 4);
}

/** The records that say `path` as it is written there, the last of each stretch the session spent on one computer, latest first. MOSS's own
 *  notes don't count: the one an agent is given on arriving names, on the new computer, what stayed on the old. */
async function saidAt(deps: NamedFilesDeps, id: string, path: string, moved: readonly Moved[]): Promise<number[]> {
  const once = JSON.stringify(path).slice(1, -1), text = [once, JSON.stringify(once).slice(1, -1)];
  const all = deps.history(id), at: number[] = [], stretches = new Set<number>();
  for (let i = all.length - 1, n = 0; i >= 0 && stretches.size <= moved.length; i--, n++) {
    const r = all[i]!, k = moved.filter((m) => r.seq >= m.at).length;
    if (!stretches.has(k) && !isNote(r)) {
      const said = JSON.stringify(r);
      // (A tool's arguments are kept as text of their own.)
      if (text.some((t) => said.includes(t))) { stretches.add(k); at.push(r.seq); }
    }
    if (n % 1_000 === 999) await new Promise<void>((r) => setTimeout(r, 0));
  }
  return at;
}
const isNote = (r: object): boolean => { const i = r as { type?: string; input?: { from?: string } }; return i.type === "input" && i.input?.from === "notice"; };

async function look(deps: NamedFilesDeps, id: string, name: Named): Promise<{ name: string; places: Place[] }> {
  if ("kept" in name) throw new ContractError("not_found", "That file isn't in a conversation.");
  if ("own" in name) return { name: name.own, places: [{ computer: name.on, path: name.own, own: true }] };
  const s = deps.session(id);
  if (s === undefined) throw new ContractError("not_found", "That session isn't here.");
  if ("output" in name) {
    // Its keeper's folder first; the copy that stayed where it was before a move.
    const on = [s.computer, ...(s.moved ?? []).map((m) => m.from).reverse()].filter((c, i, all) => all.findIndex((x) => same(x, c)) === i);
    return { name: name.output, places: on.map((computer) => ({ computer, path: name.output, output: true as const })) };
  }
  if ("path" in name) {
    const paths = spellings(name.path);
    // (A link's address comes with its spaces as `%20`, whichever way the reply wrote it.)
    let seqs: number[] = [];
    for (const p of [name.path, ...paths]) if ((seqs = await saidAt(deps, id, p, s.moved ?? [])).length > 0) break;
    if (seqs.length === 0) throw new ContractError("not_found", "That file isn't named in this conversation.");
    // Each way to read it where the session is now, before any where it stayed.
    const places = seqs.flatMap((seq) => {
      const each = paths.map((p) => placesOf(s, seq, p, /^(?:home|disk)\/([^/]+)\//.exec(p)?.[1]));
      return each[0]!.flatMap((_, n) => each.flatMap((at) => at[n] ?? [])).concat(each.flatMap((at) => at.slice(each[0]!.length)));
    });
    return { name: slashes(paths.at(-1) ?? name.path).split("/").filter((p) => p !== "").at(-1) ?? name.path, places };
  }
  const entry = listedFile(deps, id, name.seq, name.n);
  if (entry === undefined) throw new ContractError("not_found", "no file is listed there");
  if (entry.state === "missing" || entry.state === "refused") throw new ContractError("not_found", `${entry.name} isn't there any more.`);
  const written = entry.written ?? entry.treePath;
  if (written === undefined) throw new ContractError("not_found", `${entry.name} isn't there any more.`);
  return { name: entry.name, places: placesOf(s, name.seq, written, entry.treePath === undefined ? undefined : /^(?:home|disk)\/([^/]+)/.exec(entry.treePath)?.[1]) };
}

/** A place of this computer's on its disk, by the read rules here. Undefined: neither a file nor a folder is there. */
async function here(deps: NamedFilesDeps, id: string, { path, output, own }: Place): Promise<{ path: string; size: number; changedAt: number; folder?: true } | undefined> {
  if (own === true) {
    const file = deps.own === undefined ? undefined : await ownFile(deps.own, path);
    const st = file === undefined ? undefined : await stat(file).catch(() => undefined);
    return st === undefined ? undefined : { path: file!, size: st.size, changedAt: st.mtimeMs };
  }
  let at: string | undefined;
  if (output === true) {
    // A plain file of that folder itself, never a path.
    const file = join(outdirPath(deps.mossHome, id), path);
    at = !path.startsWith(".") && !/[\\/]/.test(path) && (await lstat(file).catch(() => undefined))?.isFile() ? file : undefined;
  } else if (isDisk(path) || path.startsWith("~/") || /^file:/i.test(path)) { const w = writtenPlace(path, deps.userHome); at = w !== undefined && "path" in w ? w.path : undefined; }
  else if (/^(home|disk|bots)\//.test(path)) at = treeToLocal(deps, path);
  else {
    // As a tool names a file of the session's folder: the folder it is, or was, in here.
    const s = deps.session(id)!;
    const root = same(s.computer, deps.computer) ? (s.root === undefined ? undefined : treeToLocal(deps, s.root)) : (s.moved ?? []).findLast((m) => same(m.from, deps.computer))?.root.was;
    at = root === undefined || slashes(path).split("/").includes("..") ? undefined : under(root, path);
  }
  const real = at === undefined ? undefined : await realpath(await heldNow(deps.mossHome, id, at)).catch(() => undefined);
  if (real === undefined) return undefined;
  const why = await deps.refusal?.(id, real);
  if (why !== undefined) throw new ContractError("refused", `That file can't be read on ${deps.computer} (${why}).`);
  const st = await stat(real).catch(() => undefined);
  return st?.isFile() ? { path: real, size: st.size, changedAt: st.mtimeMs } : st?.isDirectory() ? { path: real, size: 0, changedAt: st.mtimeMs, folder: true } : undefined;
}

/** What this computer answers another of the person's about a name in a session both have: only what lies here. */
export async function answerFile(deps: NamedFilesDeps, raw: unknown): Promise<FileAnswer> {
  const q = FileAsk.parse(raw);
  for (const p of (await look(deps, q.id, q.name)).places) {
    if (!same(p.computer, deps.computer)) continue;
    const f = await here(deps, q.id, p);
    if (f === undefined) continue;
    // (To an older MOSS that asks, a folder is no file.)
    if (f.folder === true) { if ("path" in q.name && q.offset === undefined) return { exists: false, folder: true }; continue; }
    const preview = q.preview === true ? await smallPreview(f.path) : undefined;
    return { exists: true, size: f.size, changedAt: f.changedAt, ...(preview === undefined ? {} : { preview }), ...(q.offset === undefined ? {} : { dataBase64: (await bytes(f.path, q.offset, Math.min(q.max ?? CHUNK, f.size - q.offset))).toString("base64") }) };
  }
  return { exists: false };
}
const CHUNK = 3 * 1024 * 1024;

async function bytes(path: string, at: number, want: number): Promise<Buffer> {
  if (want <= 0) return Buffer.alloc(0);
  const h = await open(path, "r");
  try { const buf = Buffer.alloc(want); return buf.subarray(0, (await h.read(buf, 0, want, at)).bytesRead); } finally { await h.close(); }
}

export type Found = { name: string; size: number; changedAt: number } & ({ path: string } | { computer: string } | { /** The library's copy. */ kept: Extract<Where, { file: Kept }> });

/** What was sent under this name, when the library was given it: its id there and when, from the conversation's own record. */
interface Sent { file: string; at: number; name: string; size?: number; source?: string }
function sentAs(deps: NamedFilesDeps, id: string, name: Named): Sent | undefined {
  if (deps.kept?.() === undefined || "own" in name || "output" in name) return undefined;
  if ("kept" in name) return { file: name.kept, at: Infinity, name: "file" };
  const all = deps.history(id);
  for (let i = all.length - 1; i >= 0; i--) {
    const r = all[i]! as { seq: number; ts?: number; type: string; event?: { type: string; files?: unknown }; input?: { files?: { path: string; file?: string }[]; images?: { path: string; file?: string }[] } };
    if ("seq" in name && r.seq !== name.seq) continue;
    if (r.type === "input" && "path" in name) {
      const ref = [...(r.input?.files ?? []), ...(r.input?.images ?? [])].find((x) => x.file !== undefined && x.path === name.path);
      if (ref !== undefined) return { file: ref.file!, at: r.ts ?? 0, name: slashes(ref.path).split("/").at(-1) || "file" };
    }
    if (r.type !== "driver" || (r.event?.type !== "reply_files" && r.event?.type !== "assistant_message") || !Array.isArray(r.event.files)) { if ("seq" in name) return undefined; continue; }
    for (const raw of r.event.files) {
      const f = ReplyFile.safeParse(raw).data;
      if (f?.file === undefined || ("seq" in name ? f.n !== name.n : f.written !== name.path && f.treePath !== name.path)) continue;
      const source = f.treePath === undefined ? undefined : /^(?:home|disk)\/([^/]+)/.exec(f.treePath)?.[1];
      return { file: f.file, at: r.ts ?? 0, name: f.name, ...(f.size === undefined ? {} : { size: f.size }), ...(source === undefined ? {} : { source }) };
    }
    if ("seq" in name) return undefined;
  }
  return undefined;
}
/** The original is still what was sent. */
const unchanged = (sent: Sent, f: { size: number; changedAt: number }): boolean => f.changedAt <= sent.at && (sent.size === undefined || sent.size === f.size);

/** Why a file can't be had now, with what a card shows of it. */
class NotToHand extends ContractError {
  constructor(code: "refused" | "computer_offline", message: string, readonly state: "away" | "deleted", readonly on?: string) { super(code, message); }
}

/** The first of its places where the file is. Undefined: it is nowhere any more. Throws, with the computer's name, when one that may
 *  have it can't be reached. */
export async function findFile(deps: NamedFilesDeps, id: string, name: Named): Promise<Found | undefined> {
  const f = await find(deps, id, name);
  return f?.folder === true ? undefined : f;
}

async function find(deps: NamedFilesDeps, id: string, name: Named): Promise<(Found & { folder?: true }) | undefined> {
  let sent = sentAs(deps, id, name), away: string | undefined;
  if (sent !== undefined) {
    // The original here while it is what was sent; else the library's copy, wherever that lies.
    if (!("kept" in name)) for (const p of (await look(deps, id, name)).places) {
      const f = same(p.computer, deps.computer) ? await here(deps, id, p) : undefined;
      if (f !== undefined && f.folder !== true && unchanged(sent, f)) return { name: sent.name, ...f };
    }
    const w = await deps.kept!()!.where(sent.file, sent.source);
    if ("file" in w) return { name: w.file.name, size: w.file.size, changedAt: w.file.at, kept: w };
    if ("gone" in w) throw new NotToHand("refused", `${sent.name} was deleted from the library.`, "deleted");
    if ("away" in w) away = w.away;
    else if ("kept" in name) return undefined;
    else sent = undefined; // the library never got it: from its path, as ever
  }
  if ("kept" in name) throw new NotToHand("computer_offline", awayWords(away!, { out: deps.out, there: "that file is there" }), "away", away);
  const at = await look(deps, id, name);
  const asked = new Set<string>();
  for (const p of at.places) {
    if (same(p.computer, deps.computer)) {
      const f = await here(deps, id, p);
      if (f !== undefined && (sent === undefined ? f.folder !== true || "path" in name : f.folder !== true && unchanged(sent, f))) return { name: at.name, ...f };
      continue;
    }
    if (asked.has(p.computer.toLowerCase())) continue;
    asked.add(p.computer.toLowerCase());
    try {
      const a = FileAnswer.parse(await deps.ask(p.computer, { id, name }));
      const f = { size: a.size ?? 0, changedAt: a.changedAt ?? 0 };
      if (sent === undefined ? a.exists || a.folder === true : a.exists && unchanged(sent, f)) return { name: at.name, computer: p.computer, ...f, ...(a.folder === true ? { folder: true as const } : {}) };
    } catch (err) {
      if (!(err instanceof ContractError) || (err.code !== "computer_offline" && sent === undefined)) throw err;
      away ??= p.computer;
    }
  }
  if (away !== undefined) throw new NotToHand("computer_offline", awayWords(away, { out: deps.out, there: `${at.name} is there` }), "away", away);
  return undefined;
}

/** A file the person's own message at `seq` carried, by the library's id: only one that message has. The library's copy; one it couldn't take is had from its
 *  path, as on a computer. `name`: what its pieces are asked by. */
export async function findAttached(deps: NamedFilesDeps, id: string, seq: number, file: string): Promise<{ name: Named; file: Found } | undefined> {
  const r = deps.history(id).find((x) => x.seq === seq && x.type === "input") as { input?: { files?: { path: string; file?: string }[]; images?: { path: string; file?: string }[] } } | undefined;
  const sent = [...(r?.input?.files ?? []), ...(r?.input?.images ?? [])].find((x) => x.file === file);
  if (sent === undefined) return undefined;
  for (const name of [...(deps.kept?.() === undefined ? [] : [{ kept: file }]), { path: sent.path }]) {
    const f = await findFile(deps, id, name);
    if (f !== undefined) return { name, file: f };
  }
  return undefined;
}

/** A piece of a file found, from wherever it is. */
export async function pieceOf(deps: NamedFilesDeps, id: string, name: Named, f: Found, offset: number, max: number): Promise<Buffer> {
  if ("path" in f) return bytes(f.path, offset, Math.min(max, f.size - offset));
  if ("kept" in f) return Buffer.from(await deps.kept!()!.piece(f.kept, offset, max));
  const a = FileAnswer.parse(await deps.ask(f.computer, { id, name: name as FileAsk["name"], offset, max }));
  if (!a.exists || a.size !== f.size || a.changedAt !== f.changedAt || a.dataBase64 === undefined) throw new ContractError("refused", `${f.name} changed on ${f.computer} while it was opened. Open it again.`);
  return Buffer.from(a.dataBase64, "base64");
}

/** A picture's small preview, made on the computer that has it. */
export async function previewOf(deps: NamedFilesDeps, id: string, name: Named): Promise<string | undefined> {
  const f = await findFile(deps, id, name);
  if (f === undefined) return undefined;
  if ("kept" in f) return deps.kept!()!.preview(f.kept);
  return "path" in f ? smallPreview(f.path) : FileAnswer.parse(await deps.ask(f.computer, { id, name: name as FileAsk["name"], preview: true })).preview;
}

const FETCHED = /^from-[0-9a-f]{24}$/;
export const isFetched = (name: string): boolean => FETCHED.test(name);
const KEEP_MS = 30 * 24 * 60 * 60_000;

/** A file of another computer's as one that can be opened here: a copy beside MOSS's home, read-only, used again while the file
 *  there is the same. */
export async function fetchFile(deps: NamedFilesDeps, id: string, name: Named, f: Exclude<Found, { path: string }>): Promise<string> {
  const from = "kept" in f ? f.kept.file.id : f.computer, where = "kept" in f ? ("on" in f.kept ? f.kept.on : f.kept.file.from) : f.computer;
  const base = join(receivedRootOf(deps.mossHome), id);
  const clean = cleanFileName(f.name);
  await mkdir(base, { recursive: true, mode: 0o700 });
  const now = Date.now();
  for (const d of (await readdir(base)).filter(isFetched)) {
    const held = await stat(join(base, d, clean)).catch(() => undefined);
    if (held?.isFile() && held.size === f.size && Math.abs(held.mtimeMs - f.changedAt) < 2_000 && (await computerOf(join(base, d))) === from) return join(base, d, clean);
    const st = await stat(join(base, d)).catch(() => undefined);
    if (st !== undefined && now - st.mtimeMs > KEEP_MS) await rm(join(base, d), { recursive: true, force: true }).catch(() => {});
  }
  const disk = await statfs(base);
  if (f.size * 1.1 > disk.bavail * disk.bsize) throw new ContractError("refused", `There isn't room here for ${f.name}.`);
  const dir = join(base, `from-${randomUUID().replace(/-/g, "").slice(0, 24)}`);
  await mkdir(dir, { mode: 0o700 });
  try {
    const part = join(dir, ".part");
    const h = await open(part, "wx", 0o600);
    try {
      for (let at = 0; at === 0 || at < f.size; ) {
        const piece = await pieceOf(deps, id, name, f, at, CHUNK);
        if (at === 0) { if (refusedKind(clean, piece.subarray(0, 16)) !== undefined) throw new ContractError("refused", `${f.name} is a program, so it isn't opened from ${where}.`); }
        if (piece.length === 0 && at < f.size) throw new ContractError("refused", `${f.name} changed on ${where} while it was opened. Open it again.`);
        await h.write(piece);
        at += piece.length;
        if (f.size === 0) break;
      }
    } finally { await h.close(); }
    const mark = await open(join(dir, ".from"), "wx", 0o600);
    try { await mark.write(from); } finally { await mark.close(); }
    await utimes(part, new Date(f.changedAt), new Date(f.changedAt));
    await chmod(part, 0o400);
    await rename(part, join(dir, clean));
    return join(dir, clean);
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
const computerOf = async (dir: string): Promise<string> => { const h = await open(join(dir, ".from"), "r").catch(() => undefined); if (h === undefined) return ""; try { return (await h.readFile("utf8")).trim(); } finally { await h.close(); } };

/** The session host's side of it, for both who asks and who answers. */
export function namedFilesDeps(door: ReplyFileDoorDeps & Pick<NamedFilesDeps, "own" | "out">, host: { get(id: string): { kind: string; computer: string; root?: string } | undefined; movedOf(id: string): readonly Moved[] | undefined }, ask?: NamedFilesDeps["ask"], /** A bot's conversation too: for a file of it that the library keeps. */ any = false): NamedFilesDeps {
  return {
    ...door,
    session: (id) => { const v = host.get(id), moved = host.movedOf(id); return v === undefined || (v.kind !== "coding" && !any) ? undefined : { computer: v.computer, ...(v.root === undefined ? {} : { root: v.root }), ...(moved === undefined ? {} : { moved }) }; },
    ask: (computer, q) => (ask === undefined ? Promise.reject(new ContractError("computer_offline", `${computer} can't be reached now.`)) : ask(computer, q)),
  };
}

/** The person's app on a named file: opened as if it were here, shown in its folder where it is here, or only asked after. What the
 *  person should read is answered, not thrown. */
export async function openNamed(deps: NamedFilesDeps, id: string, name: Named, action: "open" | "reveal" | "stat"): Promise<{ name: string; exists?: boolean; size?: number; why?: string; on?: string; state?: "away" | "deleted" }> {
  let called = "path" in name ? (slashes(name.path).split("/").at(-1) || "file") : "output" in name ? name.output : "own" in name ? name.own : "file";
  try {
    const f = await find(deps, id, name);
    if (f === undefined) return { name: called.slice(0, 255), exists: false };
    called = f.name;
    if (f.folder === true && action !== "stat") {
      if (!("path" in f)) throw new ContractError("refused", `${f.name} is a folder on ${"computer" in f ? f.computer : deps.computer}, so it can't be opened here.`);
      // (Shown in the folder it is in: an app is a folder too, and isn't to be started.)
      try { await (deps.open ?? osOpen)(f.path, true); } catch { throw new ContractError("refused", `MOSS couldn't open ${f.name} here.`); }
    } else if (action !== "stat") {
      if (action === "reveal" && !("path" in f)) throw new ContractError("refused", "kept" in f ? `${f.name} is in the library, not in a folder. Open it to get a copy.` : `${f.name} is on ${f.computer}, so its folder can't be shown here. Open it to get a copy.`);
      const path = "path" in f ? f.path : await fetchFile(deps, id, name, f);
      // A path pressed in a tool's row is to be looked at: one that would run is shown in its folder.
      const runs = "path" in name && refusedKind(f.name, await bytes(path, 0, 16)) !== undefined;
      try { await (deps.open ?? osOpen)(path, action === "reveal" || runs); } catch { throw new ContractError("refused", `MOSS couldn't open ${f.name} here.`); }
    }
    const on = "path" in f ? undefined : "computer" in f ? f.computer : "on" in f.kept ? f.kept.on : undefined;
    return { name: f.name.slice(0, 255), exists: true, size: f.size, ...(on === undefined ? {} : { on }) };
  } catch (err) {
    if (!(err instanceof ContractError) || (err.code !== "refused" && err.code !== "computer_offline")) throw err;
    return { name: called.slice(0, 255), why: err.message.slice(0, 500), ...(err instanceof NotToHand ? { state: err.state, ...(err.on === undefined ? {} : { on: err.on }) } : {}) };
  }
}
