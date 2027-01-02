// `library.*`: the list, a small preview, one file to show beside it, and opening it as the conversation's files are (`named-files.ts`).
import { stat } from "node:fs/promises";
import { LIBRARY_METHODS, LIBRARY_PIECE, LIBRARY_READ_MAX, LIBRARY_VIEW_MAX, type KeptFileState } from "@waifucave/moss-protocol";
import { shownText } from "@waifucave/moss-protocol/shown-text";
import { ContractError } from "../../contracts/common";
import { handler, requireUser, type MethodHandler } from "../../rpc/handler";
import type { KeptFiles } from "../kept-files";
import { isFilmName } from "../film-still";
import { findFile, openNamed, pieceOf, previewOf, type NamedFilesDeps } from "../named-files";
import { namedBy, ownId, type Library } from "./index";
import { freeName, makeBlank, makeOwnFolder } from "./own";
import { extOf, isText, libraryKind, SHOWN_AS } from "./kinds";

const TEXT_MAX = 1024 * 1024;
const PREVIEW_TEXT = 1_000;

type RecordAt = ReturnType<NamedFilesDeps["history"]>[number];

/** A saved command isn't added to the library list. Its viewer uses the ordinary named-file read, by
 *  result number and stream filename. Look up just that record, even on a very long conversation.
 *  The path comes from the record on the engine, never from the tab. */
function commandFile(id: string, recordAt: (session: string, seq: number) => RecordAt | undefined) {
  const ref = /^r\.(\d{1,15})\.([\w-]{1,128}-(?:stdout|stderr)\.txt)\.([A-Za-z0-9._:-]{1,128})$/.exec(id);
  if (!ref) return undefined;
  const session = ref[3]!, seq = Number(ref[1]), record = recordAt(session, seq);
  const event = record?.type === "driver" && record.seq === seq ? record.event : undefined;
  if (event?.type !== "tool_result" && event?.type !== "agent_tool_call_update") return undefined;
  const text = event["output"];
  if (typeof text !== "string") return undefined;
  for (const match of text.matchAll(/^\[(stdout|stderr): \d+ of \d+ characters shown\. Full output: ([^\r\n]+[\\/]bash-output[\\/]([\w-]+-\1\.txt))\]\r?$/gm)) {
    if (match[3] === ref[2]) return { session, name: { path: match[2]! }, title: ref[2]!, record: record! };
  }
  return undefined;
}

export function libraryMethods(deps: { library: Library; files(): NamedFilesDeps; resultAt?(session: string, seq: number): RecordAt | undefined; kept?: KeptFiles; localDevice?: string; /** The person's own files' folder here. */ own?: { dir: string; said: string; self(): string; pathOf(name: string): string | undefined } }): Record<string, MethodHandler> {
  const M = LIBRARY_METHODS;
  const one = (id: string) => { const f = namedBy(id); if (f === undefined) throw new ContractError("not_found", "no such file"); return f; };
  /** What the person should read is answered, not thrown. */
  const said = (err: unknown): string => { if (!(err instanceof ContractError) || (err.code !== "refused" && err.code !== "computer_offline")) throw err; return err.message.slice(0, 500); };
  const read = async (f: ReturnType<typeof one>, want: number): Promise<{ name: string; size: number; bytes: Buffer } | undefined> => {
    const d = deps.files(), at = await findFile(d, f.session, f.name);
    if (at === undefined) return undefined;
    const pieces: Buffer[] = [];
    for (let n = 0; n < Math.min(want, at.size); ) {
      const p = await pieceOf(d, f.session, f.name, at, n, Math.min(LIBRARY_PIECE, want - n));
      if (p.length === 0) break;
      pieces.push(p);
      n += p.length;
    }
    return { name: at.name, size: at.size, bytes: Buffer.concat(pieces) };
  };
  return {
    [M.libraryList.name]: handler(M.libraryList, async (p, ctx) => { requireUser(ctx, "look at the library"); return deps.library.list(p); }),
    [M.libraryPreview.name]: handler(M.libraryPreview, async ({ id }, ctx) => {
      requireUser(ctx, "look at the library");
      const f = one(id);
      try {
        // (One a message carries may be asked for before the list has it.)
        const name = id.startsWith("o.") ? id : deps.library.nameOf(id) ?? (await findFile(deps.files(), f.session, f.name))?.name ?? "";
        if (isText(name) && libraryKind(name) !== "page") { const got = await read(f, 4 * PREVIEW_TEXT); return got === undefined ? {} : { text: shownText(got.bytes, got.size > got.bytes.length).slice(0, PREVIEW_TEXT) }; }
        const picture = SHOWN_AS[extOf(name)]?.startsWith("image/") || /\.(heic|tiff?)$/i.test(name) || isFilmName(name) ? await previewOf(deps.files(), f.session, f.name) : undefined;
        return picture === undefined ? {} : { picture };
      } catch (err) { said(err); return {}; }
    }),
    [M.libraryRead.name]: handler(M.libraryRead, async ({ id, offset = 0, whole, piece: most }, ctx) => {
      const caller = requireUser(ctx, "look at the library");
      const command = caller.client === "app" && (caller.device === undefined || caller.device === deps.localDevice) && whole && most && deps.resultAt
        ? commandFile(id, deps.resultAt) : undefined;
      const f = command ?? one(id), name = command?.title ?? deps.library.nameOf(id) ?? ("output" in f.name ? f.name.output : "own" in f.name ? f.name.own : "file");
      try {
        const text = whole !== true && isText(name), mediaType = SHOWN_AS[extOf(name)];
        const files = deps.files();
        const found = await findFile(command ? { ...files, history: () => [command.record] } : files, f.session, f.name);
        if (found === undefined) return { name, why: `${name} isn't there any more.` };
        if (text) { const got = (await read(f, TEXT_MAX))!; return { name, size: got.size, text: shownText(got.bytes, got.size > TEXT_MAX), ...(got.size > TEXT_MAX ? { cut: true as const } : {}) }; }
        if (whole === true && most === undefined && found.size > LIBRARY_VIEW_MAX) return { name, size: found.size, why: `${name} is too large to show here. Open it instead.` };
        if (whole !== true && (mediaType === undefined || found.size > LIBRARY_READ_MAX)) return { name, size: found.size };
        const piece = await pieceOf(files, f.session, f.name, found, offset, whole === true ? most ?? LIBRARY_PIECE : LIBRARY_PIECE), next = offset + piece.length;
        return { name, size: found.size, ...(mediaType === undefined ? {} : { mediaType }), dataBase64: piece.toString("base64"), ...(piece.length > 0 && next < found.size ? { next } : {}) };
      } catch (err) { return { name, why: said(err) }; }
    }),
    [M.libraryFiles.name]: handler(M.libraryFiles, async ({ ids }, ctx) => {
      requireUser(ctx, "look at a conversation's files");
      const files = await Promise.all(ids.map(async (id): Promise<KeptFileState> => {
        const w = await deps.kept?.where(id);
        if (w === undefined || "none" in w) return { id, state: "none" };
        if ("file" in w) return { id, state: "ready", on: deps.kept!.on(w), name: w.file.name, size: w.file.size };
        return "gone" in w ? { id, state: "deleted" } : { id, state: "away", on: w.away };
      }));
      return { files };
    }),
    [M.librarySpace.name]: handler(M.librarySpace, async (_, ctx) => {
      requireUser(ctx, "look at the library");
      if (deps.kept === undefined) throw new ContractError("refused", "This environment keeps no files.");
      const [{ on, bytes, files, away }, waiting] = await Promise.all([deps.kept.list(), deps.kept.waiting()]);
      return { on, bytes, files: files.length, ...(away === undefined ? {} : { away }), waiting };
    }),
    [M.libraryRemove.name]: handler(M.libraryRemove, async ({ files }, ctx) => {
      requireUser(ctx, "delete files of the library");
      if (deps.kept === undefined) throw new ContractError("refused", "This environment keeps no files.");
      await deps.kept.remove(files);
      return { ok: true as const };
    }),
    [M.libraryCreate.name]: handler(M.libraryCreate, async ({ name, extension }, ctx) => {
      requireUser(ctx, "create a file in the library");
      const folder = deps.own;
      if (!folder || folder.pathOf("") === undefined) throw new ContractError("refused", "Your home on this environment can't hold the library's files.");
      const free = await makeBlank(folder, name, extension);
      return { id: ownId(folder.self(), free), name: free };
    }),
    [M.libraryPlace.name]: handler(M.libraryPlace, async ({ name, extension }, ctx) => {
      requireUser(ctx, "save a file in the library");
      if (deps.own === undefined || deps.own.pathOf("") === undefined) throw new ContractError("refused", "Your home on this environment can't hold the library's files.");
      await makeOwnFolder(deps.own);
      const free = await freeName(deps.own.dir, name, extension);
      return { id: ownId(deps.own.self(), free), name: free, path: deps.own.pathOf(free)!, folder: deps.own.said };
    }),
    [M.libraryOwn.name]: handler(M.libraryOwn, async (_, ctx) => {
      requireUser(ctx, "look at the library");
      if (deps.own === undefined) throw new ContractError("refused", "This environment has no library folder.");
      const root = (await stat(deps.own.dir).catch(() => undefined))?.isDirectory() ? deps.own.pathOf("") : undefined;
      return { folder: deps.own.said, ...(root === undefined ? {} : { root }) };
    }),
    [M.libraryOpen.name]: handler(M.libraryOpen, async ({ id, action }, ctx) => {
      const caller = requireUser(ctx, "open a file");
      if (caller.device !== undefined && caller.device !== deps.localDevice) throw new ContractError("refused", "a file is opened from the app on this environment");
      const f = one(id);
      const { on: _on, state: _state, ...r } = await openNamed(deps.files(), f.session, f.name, action);
      return r;
    }),
  };
}
