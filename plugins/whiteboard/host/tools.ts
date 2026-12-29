import type { Channel, FilesApi } from "@waifucave/moss-plugin-sdk";
import { checkedBytes } from "../../../vendor/craft/edit";
import { writeLarge } from "@waifucave/moss-plugin-sdk";
import { readWhole } from "../../creative/host/files";
import { hashOf } from "../../office/shared/last-saved";
import { fitted } from "../../office/shared/fit";
import type { ToolDef, ToolResult } from "../../creative/host/tools";
import { alignments, board, bounds, change, colors, emptyBoard, kinds, type Board, type Change } from "../shared/board";
import { base, bytesOf, decode, extension, picture } from "../shared/files";
import { svg } from "../shared/drawing";
import { charts, comparisons, dataPage, emptyPage, fromTable, query, refreshed, sources, whetherBehind, type Options, type Table } from "../shared/data";
import { readSource } from "./source";

export const string = { type: "string" };
const number = { type: "number" };
export const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
export const array = (items: unknown) => ({ type: "array", items });
const item = { id: string, kind: { enum: kinds, type: "string" }, text: string, x: number, y: number, w: number, h: number,
  color: { enum: colors, type: "string" }, group: string, points: array(object({ x: number, y: number }, ["x", "y"])) };
const path = { ...string, description: "A .whiteboard file in MOSS files. Omit for the current session’s open board, including unsaved edits." };
const view = object({
  question: string, search: string, measure: { type: ["string", "null"], description: "Use null to count rows." }, label: string,
  chart: { type: "string", enum: charts },
  sort: { anyOf: [object({ column: string, descending: { type: "boolean" } }, ["column"]), { type: "null" }] },
  filter: { anyOf: [object({ column: string, op: { type: "string", enum: comparisons }, value: string }, ["column", "op", "value"]), { type: "null" }] },
});
const dataPath = { ...string, description: "A .datapage file. Omit to use this session’s open data page." };
export const TOOLS: (ToolDef & { title: string })[] = [
  { name: "DataPageRead", title: "Read table", description: "Inspect a data page or a CSV, JSON or read-only SQLite file. Returns columns, rows, available tables, filtered figures and chart. Try view settings without saving.", annotations: { readOnlyHint: true },
    inputSchema: object({ path: string, table: string, view, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1 } }) },
  { name: "DataPageEdit", title: "Edit data page", description: "Create or change a data page to answer a question. Give a source file or inline data and choose the question, group label, numeric measure, chart, sort and filters in view. Refresh rereads the source.",
    inputSchema: object({ path: dataPath, source: string, table: string, data: object({ columns: array(string), rows: array(array({ type: ["number", "string", "boolean", "null"] })) }, ["columns", "rows"]), view, refresh: { type: "boolean" } }) },
  { name: "WhiteboardRead", title: "Read whiteboard", description: "Read a board as objects and connections. Set picture to also see a PNG.", annotations: { readOnlyHint: true }, inputSchema: object({ path, picture: { type: "boolean" } }) },
  { name: "WhiteboardEdit", title: "Edit whiteboard", description: "Create or edit a board. Draw a diagram from paths like ['Start -> Review -> Done', 'Review -> Revise']. Leave x and y out for a free spot. An edit without a path goes into the open panel’s undo history.", inputSchema: object({
    path, diagram: array(string), add: array(object({ ...item, imagePath: string }, ["kind"])), update: array(object(item, ["id"])),
    connect: array(object({ id: string, from: string, to: string, text: string }, ["from", "to"])), remove: array(string),
    arrange: object({ ids: array(string), how: { type: "string", enum: alignments } }, ["ids", "how"]),
  }) },
  { name: "WhiteboardExport", title: "Export whiteboard", description: "Export the entire board to a separate PNG or SVG file.", inputSchema: object({ path, output: string, replace: { type: "boolean" } }, ["output"]) },
];

export async function render(b: Board, format: string, limit = 4096): Promise<Uint8Array> {
  const source = svg(b);
  if (format === "svg") return new TextEncoder().encode(source);
  if (format !== "png") throw new Error("Choose a .png or .svg file.");
  const { w, h } = bounds(b.items, 40);
  const family = process.platform === "linux" ? "DejaVu Sans" : "Arial";
  const { Resvg } = await import("@resvg/resvg-js");
  return new Resvg(source, { font: { defaultFontFamily: family, sansSerifFamily: family }, fitTo: { mode: "zoom", value: Math.min(2, limit / Math.max(w, h)) } }).render().asPng();
}

export interface Context { files: FilesApi; current(kind: string): Promise<Channel> }
export const result = (value: unknown): ToolResult => ({ content: [{ type: "text", text: fitted(value) }] });
export async function save(files: FilesApi, path: string, bytes: Uint8Array, was?: string) {
  await writeLarge(files, path, checkedBytes(bytes, async () => {
    const exists = await files.stat(path);
    if (exists && was === undefined) throw new Error("Choose a new file name.");
    if (was !== undefined && (!exists || hashOf(await readWhole(files, path)) !== was)) throw new Error("The file changed. Read it again.");
  }));
}

export async function runTool(ctx: Context, name: string, args: unknown): Promise<ToolResult> {
  if (name === "DataPageRead" || name === "DataPageEdit") return dataTool(ctx, name === "DataPageEdit", args as DataArgs);
  const a = args as Change & { path?: string; output?: string; picture?: boolean; replace?: boolean };
  const { files } = ctx;
  if (a.path !== undefined && extension(a.path) !== "whiteboard") throw new Error("Use a .whiteboard file.");
  const channel = a.path === undefined ? await ctx.current("whiteboard") : undefined;
  const snapshot = await channel?.request({ op: "read" });
  const old = a.path !== undefined && (name !== "WhiteboardEdit" || await files.stat(a.path)) ? await readWhole(files, a.path) : snapshot?.bytes;
  let b = old ? board(decode(old)) : emptyBoard();
  if (name === "WhiteboardEdit") {
    const add = await Promise.all((a.add ?? []).map(async i => i.imagePath ? { ...i, image: picture(await readWhole(files, i.imagePath)) } : i));
    b = change(b, { ...a, add });
    if (channel) await channel.request({ op: "edit", version: (snapshot!.msg as { version: number }).version }, bytesOf(b));
    else await save(files, a.path!, bytesOf(b), old ? hashOf(old) : undefined);
  } else if (name === "WhiteboardExport") {
    if (!a.output) throw new Error("Name an output file.");
    const bytes = await render(b, extension(a.output));
    if (a.replace === true) await writeLarge(files, a.output, bytes);
    else await save(files, a.output, bytes);
    return result({ output: a.output, bytes: bytes.length });
  } else if (name !== "WhiteboardRead") throw new Error("Unknown whiteboard tool.");
  const answer = result({ path: a.path, inPanel: !!channel, items: b.items.map(({ image, ...i }) => ({ ...i, ...(image ? { embedded: true } : {}) })), arrows: b.arrows });
  if (name === "WhiteboardRead" && a.picture) {
    const png = await render(b, "png", 1400);
    const data = png.byteLength < 640_000 ? Buffer.from(png).toString("base64") : await new Bun.Image(png).resize(960, 960, { fit: "inside" }).png().toBase64();
    answer.content.push({ type: "image", mimeType: "image/png", data });
  }
  return answer;
}

interface DataArgs { path?: string; source?: string; data?: Table; table?: string; view?: Options; refresh?: boolean; limit?: number; offset?: number }
async function dataTool(ctx: Context, write: boolean, a: DataArgs): Promise<ToolResult> {
  const { files } = ctx;
  const raw = a.path !== undefined && sources.includes(extension(a.path));
  if (a.path !== undefined && extension(a.path) !== "datapage" && (!raw || write)) throw new Error("Write a separate .datapage file.");
  if (a.source && a.data) throw new Error("Choose one source or table.");
  const channel = a.path === undefined ? await ctx.current("datapage") : undefined;
  const snapshot = await channel?.request({ op: "read" });
  const old = !raw && a.path !== undefined && (!write || await files.stat(a.path)) ? await readWhole(files, a.path) : snapshot?.bytes;
  let page = old ? dataPage(decode(old)) : emptyPage();
  const source = raw ? a.path : a.source ?? (a.refresh || a.table ? page.source?.path : undefined);
  if (a.data) page = fromTable(a.data);
  else if (source) {
    const table = a.table ?? (source === page.source?.path ? page.source.table : undefined);
    const next = await whetherBehind(readSource({ path: source, name: base(source), table }, await readWhole(files, source)), p => files.stat(p));
    page = source === page.source?.path ? refreshed(page, next) : next;
  } else if (a.refresh || a.table) throw new Error("Give a source file to read again.");
  const { question, chart, sort, filter, label, measure, search } = dataPage({ ...page, ...a.view, ...(a.view?.measure === null ? { measure: undefined } : {}) });
  const settings = { question, chart, sort, filter, label, measure, search };
  page = { ...page, ...settings };
  if (write) {
    if (!page.columns.length) throw new Error("Give a source or a table with columns.");
    if (channel) await channel.request({ op: "edit", version: (snapshot!.msg as { version: number }).version }, bytesOf(page));
    else await save(files, a.path!, bytesOf(page), old ? hashOf(old) : undefined);
  }
  const { rows, ...figures } = query(page);
  const offset = a.offset ?? 0;
  const { behind, encoding } = page.source ?? {};
  const notes = [
    ...(encoding ? ["The CSV isn't UTF-8: it was read as Shift_JIS (as Excel saves it in Japan)."] : []),
    ...(behind === true ? ["The newest rows may be missing: this database has a file beside it with changes that aren't read (another program may have it open). Tell the person."] : []),
    ...(behind === "unknown" ? ["If another program has this database open, its newest rows may be missing: it couldn't be checked."] : []),
  ];
  return result({ ...(notes.length ? { note: notes.join(" ") } : {}), path: a.path, inPanel: !!channel, source: page.source, columns: page.columns, view: settings, ...figures, offset, rows: rows.slice(offset, offset + (a.limit ?? 100)) });
}
