// `library.*`: the list, a small preview, one file to show beside it, and opening it as the conversation's files are (`named-files.ts`).
import { LIBRARY_METHODS, LIBRARY_PIECE, LIBRARY_READ_MAX, LIBRARY_VIEW_MAX } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import { handler, requireUser, type MethodHandler } from "../../rpc/handler";
import { findFile, openNamed, pieceOf, previewOf, type NamedFilesDeps } from "../named-files";
import { namedBy, type Library } from "./index";
import { extOf, isText, libraryKind, SHOWN_AS } from "./kinds";

const TEXT_MAX = 1024 * 1024;
const PREVIEW_TEXT = 1_000;

export function libraryMethods(deps: { library: Library; files(): NamedFilesDeps; localDevice?: string }): Record<string, MethodHandler> {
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
        const name = id.startsWith("o.") ? id : deps.library.nameOf(id) ?? "";
        if (isText(name) && libraryKind(name) !== "page") { const got = await read(f, 4 * PREVIEW_TEXT); return got === undefined ? {} : { text: new TextDecoder().decode(got.bytes).slice(0, PREVIEW_TEXT) }; }
        const picture = SHOWN_AS[extOf(name)]?.startsWith("image/") || /\.(heic|tiff?)$/i.test(name) ? await previewOf(deps.files(), f.session, f.name) : undefined;
        return picture === undefined ? {} : { picture };
      } catch (err) { said(err); return {}; }
    }),
    [M.libraryRead.name]: handler(M.libraryRead, async ({ id, offset = 0, whole }, ctx) => {
      requireUser(ctx, "look at the library");
      const f = one(id), name = deps.library.nameOf(id) ?? ("output" in f.name ? f.name.output : "file");
      try {
        const text = whole !== true && isText(name), mediaType = SHOWN_AS[extOf(name)];
        const found = await findFile(deps.files(), f.session, f.name);
        if (found === undefined) return { name, why: `${name} isn't there any more.` };
        if (text) { const got = (await read(f, TEXT_MAX))!; return { name, size: got.size, text: new TextDecoder().decode(got.bytes), ...(got.size > TEXT_MAX ? { cut: true as const } : {}) }; }
        if (whole === true && found.size > LIBRARY_VIEW_MAX) return { name, size: found.size, why: `${name} is too large to show here. Open it instead.` };
        if (whole !== true && (mediaType === undefined || found.size > LIBRARY_READ_MAX)) return { name, size: found.size };
        const piece = await pieceOf(deps.files(), f.session, f.name, found, offset, LIBRARY_PIECE), next = offset + piece.length;
        return { name, size: found.size, ...(mediaType === undefined ? {} : { mediaType }), dataBase64: piece.toString("base64"), ...(piece.length > 0 && next < found.size ? { next } : {}) };
      } catch (err) { return { name, why: said(err) }; }
    }),
    [M.libraryOpen.name]: handler(M.libraryOpen, async ({ id, action }, ctx) => {
      const caller = requireUser(ctx, "open a file");
      if (caller.device !== undefined && caller.device !== deps.localDevice) throw new ContractError("refused", "a file is opened from the app on this computer");
      const f = one(id);
      return openNamed(deps.files(), f.session, f.name, action);
    }),
  };
}
