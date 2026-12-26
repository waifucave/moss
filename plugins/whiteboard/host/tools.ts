import type { Channel, FilesApi } from "@waifucave/moss-plugin-sdk";
import { writeLarge } from "@waifucave/moss-plugin-sdk";
import { readWhole } from "../../creative/host/files";
import { hashOf } from "../../office/shared/last-saved";
import { fitted } from "../../office/shared/fit";
import type { ToolDef, ToolResult } from "../../creative/host/tools";
import { alignments, board, bounds, change, colors, emptyBoard, kinds, type Board, type Change } from "../shared/board";
import { bytesOf, decode, extension, picture } from "../shared/files";
import { svg } from "../shared/drawing";

export const string = { type: "string" };
const number = { type: "number" };
export const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
export const array = (items: unknown) => ({ type: "array", items });
const item = { id: string, kind: { enum: kinds, type: "string" }, text: string, x: number, y: number, w: number, h: number,
  color: { enum: colors, type: "string" }, group: string, points: array(object({ x: number, y: number }, ["x", "y"])) };
const path = { ...string, description: "A .whiteboard file in MOSS files. Omit for the current session’s open board, including unsaved edits." };
export const TOOLS: ToolDef[] = [
  { name: "WhiteboardRead", description: "Read a board as objects and connections. Set picture to also see a PNG.", annotations: { readOnlyHint: true }, inputSchema: object({ path, picture: { type: "boolean" } }) },
  { name: "WhiteboardEdit", description: "Create or edit a board. Draw a diagram from paths like ['Start -> Review -> Done', 'Review -> Revise']. Leave x and y out for a free spot. An edit without a path goes into the open panel’s undo history.", inputSchema: object({
    path, diagram: array(string), add: array(object({ ...item, imagePath: string }, ["kind"])), update: array(object(item, ["id"])),
    connect: array(object({ id: string, from: string, to: string, text: string }, ["from", "to"])), remove: array(string),
    arrange: object({ ids: array(string), how: { type: "string", enum: alignments } }, ["ids", "how"]),
  }) },
  { name: "WhiteboardExport", description: "Export the entire board to a separate PNG or SVG file.", inputSchema: object({ path, output: string, replace: { type: "boolean" } }, ["output"]) },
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
  const exists = await files.stat(path);
  if (exists && was === undefined) throw new Error("Choose a new file name.");
  if (was !== undefined && (!exists || hashOf(await readWhole(files, path)) !== was)) throw new Error("The file changed. Read it again.");
  await writeLarge(files, path, bytes);
}

export async function runTool(ctx: Context, name: string, args: unknown): Promise<ToolResult> {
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
