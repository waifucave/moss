// A file of a conversation by the id the library keeps it under: whether it is this session's to use, and how it is shown again.
//
// * The one rule, for `get_file`, a bot's message and `send_file` alike: the id stands in the session's own conversation, in a message to it or on a
//   file it showed itself, or the session put the file into the library.
// * A tool that saved a file names an id beside its path before anything is kept (`withFileIds`): the file goes into the library under it once the id is
//   used, so that a picture nobody sends fills nothing. What the id stands for is read out of the conversation's own record.
import { stat } from "node:fs/promises";
import { REPLY_FILE_SEND_MAX, ReplyFile } from "@waifucave/moss-protocol";
import { awayWords, type OutOf } from "../links/away";
import { isFilmName } from "./film-still";
import type { KeptFiles, Where } from "./kept-files";
import { newKeptId } from "./kept-files/store";
import { isPictureName, makePreview, REASONS } from "./reply-files";

export const FILE_IDS = /\bfile_[0-9a-f]{32}\b/g;
export const isFileId = (s: string): boolean => /^file_[0-9a-f]{32}$/.test(s);
/** Every id in a text, each once. */
export const fileIdsIn = (text: string): string[] => [...new Set(text.match(FILE_IDS) ?? [])];

export type FileRecord = { type: string; ts?: number; event?: { type: string; [k: string]: unknown }; input?: unknown };
/** How a session was given an id: on a file shown there (`entry`), with a file the person sent (`path`), or in words. */
export interface GivenAs { entry?: ReplyFile; path?: string; at: number }

const refsOf = (input: unknown): { path?: unknown; file?: unknown }[] => {
  const i = (input ?? {}) as { files?: unknown; images?: unknown };
  return [i.files, i.images].flatMap((l) => (Array.isArray(l) ? (l as { path?: unknown; file?: unknown }[]) : []));
};

/** The latest word on it, a file before mere words; undefined: it was never given. */
export function givenAs(records: readonly FileRecord[], id: string): GivenAs | undefined {
  let words: GivenAs | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i]!, at = r.ts ?? 0;
    if (r.type === "input") {
      if (!JSON.stringify(r.input ?? null).includes(id)) continue;
      const ref = refsOf(r.input).find((f) => f.file === id);
      if (typeof ref?.path === "string") return { path: ref.path, at };
      words ??= { at };
    } else if (r.type === "driver" && (r.event?.type === "reply_files" || r.event?.type === "assistant_message") && Array.isArray(r.event["files"])) {
      const raw = r.event["files"].find((f) => (f as { file?: unknown } | null)?.file === id);
      if (raw === undefined) continue;
      const entry = ReplyFile.safeParse(raw).data;
      if (entry !== undefined) return { entry, at };
      words ??= { at };
    }
  }
  return words;
}

const SAVED = /^((?:Saved (?:an image|a file) to|Saved:) [^\n]*[^\s\n])$/gm;
/** One that waits for room in the outputs folder (`computers/mcp.ts`, `keepOutputFiles`): it has its id from the start. */
const HELD = /^(A file was made but couldn't be put in the outputs folder: [^\n]*? It is kept at [^\n]+?)(, and is moved to the outputs folder once there is room\.[^\n]*)$/gm;
/** What a tool says of the files it saved, with an id beside each path. */
export const withFileIds = (text: string): string => text.replace(SAVED, (line) => (/\(file_[0-9a-f]{32}\)$/.test(line) ? line : `${line} (${newKeptId()})`))
  .replace(HELD, (line, at: string, after: string) => (/\(file_[0-9a-f]{32}\)$/.test(at) ? line : `${at} (${newKeptId()})${after}`));
/** The path a tool of this conversation named the id beside. */
export function savedAs(records: readonly FileRecord[], id: string): string | undefined {
  const line = new RegExp(`^(?:(?:Saved (?:an image|a file) to|Saved:) (.+) \\(${id}\\)|A file was made but couldn't be put in the outputs folder: .*? It is kept at (.+) \\(${id}\\), and is moved .*)$`, "m");
  for (let i = records.length - 1; i >= 0; i--) {
    const e = records[i]!.type === "driver" ? records[i]!.event : undefined, output = e?.type === "tool_result" ? e["output"] : undefined;
    const said = typeof output === "string" && output.includes(id) ? line.exec(output) : null, path = said?.[1] ?? said?.[2];
    if (path !== undefined) return path;
  }
  return undefined;
}

/** As far as can be said now, the library never had it: neither held nor deleted. (An environment that is off might have it: then it is the same file again.) */
export const nothingKept = (w: Where): boolean => !("file" in w) && !("gone" in w);

export interface ByIdDeps {
  kept: KeptFiles;
  session: string;
  records(): readonly FileRecord[];
  /** Where an entry's original lies on this disk, if it does. */
  real(entry: ReplyFile): string | undefined;
  out: OutOf | undefined;
  /** Where a file that waited for room is now (`computers/held-files.ts`); any other path as it is. */
  now?(path: string): Promise<string>;
}
/** `path`: the library doesn't have it (yet), and it is to be sent from there; `as`: under this id. */
export type ById = { entry: Omit<ReplyFile, "n"> } | { path: string; as?: string } | { refused: string };

const shown = ({ n: _n, title: _t, caption: _c, ...entry }: ReplyFile): Omit<ReplyFile, "n"> => entry;

export async function fileById(d: ByIdDeps, id: string): Promise<ById> {
  const now = async (path: string): Promise<string> => (await d.now?.(path)) ?? path;
  const records = d.records(), given = givenAs(records, id), w = await d.kept.where(id);
  if (given === undefined && !("file" in w && w.file.session === d.session)) {
    const path = nothingKept(w) ? savedAs(records, id) : undefined;
    return path === undefined ? { refused: "it isn't a file of this conversation" } : { path: await now(path), as: id };
  }
  if ("gone" in w) return { refused: "the person deleted it from the library" };
  if ("away" in w) return given?.entry === undefined ? { refused: awayWords(w.away, { out: d.out, there: "that file is there" }) } : { entry: shown(given.entry) };
  if ("none" in w) {
    const path = given?.path ?? given?.entry?.written;
    return path === undefined || isFileId(path) ? { refused: "the library doesn't have it" } : { path: await now(path) };
  }
  const { name, size } = w.file, picture = isPictureName(name);
  const taken = d.kept.originals.get(id), was = taken ?? (given?.entry === undefined ? undefined : { entry: given.entry, at: given.at });
  const preview = was?.entry.preview ?? (picture || isFilmName(name) ? await soon("here" in w ? makePreview(w.here, undefined, name) : d.kept.preview(w)) : undefined);
  // The person opens the original while it is still what the library has; an id stands where its path would.
  const real = was === undefined ? undefined : d.real(was.entry);
  const original = was !== undefined && (real === undefined ? taken !== undefined : await unchanged(real, size, was.at));
  return { entry: {
    ...(original ? { ...(was.entry.written === undefined ? {} : { written: was.entry.written }), ...(was.entry.treePath === undefined ? {} : { treePath: was.entry.treePath }) } : { written: id }),
    name, size, kind: picture ? "picture" : "file", ...(size > REPLY_FILE_SEND_MAX ? { state: "too_large" as const, reason: REASONS.tooLarge } : { state: "ok" as const }), ...(preview === undefined ? {} : { preview }), file: id,
  } };
}

const unchanged = (path: string, size: number, at: number): Promise<boolean> => stat(path).then((s) => s.isFile() && s.size === size && s.mtimeMs <= at, () => false);
/** A small picture is waited for a moment: without one the file is a card. */
async function soon(making: Promise<string | undefined>): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), 5_000); });
  return Promise.race([making.catch(() => undefined), late]).finally(() => clearTimeout(timer));
}
