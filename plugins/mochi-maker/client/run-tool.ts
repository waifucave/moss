// Runs one tool request on the editor's `window.mochi` and answers in the shape the host half returns to the model. This
// is the panel's half of every `mochi_*` tool; it holds no state of its own.
import { fitImage, sheetOf, type Scaler } from "./images";
import type { Files } from "../shared/blobs";
import { isRelativeInside } from "../shared/project-files";
import type { ImagePart, PanelReply, PanelRequest, ToolError } from "../shared/protocol";

/** `window.mochi` (the editor's agent surface), as far as these tools use it. Calls name their author in `options`. */
export interface MochiLike {
  run(label: string, items: unknown[], options?: Record<string, unknown>): Promise<unknown>;
  undo(steps?: number): unknown;
  redo(steps?: number): unknown;
  history(): unknown;
  describe(what?: string | { search: string }): unknown;
  schema(kind: string): unknown;
  errorCodes(): unknown;
  query(q?: unknown): unknown;
  get(ref: string): unknown;
  validate(): unknown;
  diff(from: number, to?: number): unknown;
  export(): Promise<unknown>;
  exportMovie(settings: Record<string, unknown>): Promise<unknown>;
  pose(): Record<string, number>;
  setPose(values: Record<string, number>): Record<string, number>;
  selection(): unknown;
  evaluate(): unknown;
  settled(): Promise<{ revision: number }>;
  screenshot(): Promise<string>;
  errorJson?(e: unknown): unknown;
}

export interface RunDeps {
  mochi: MochiLike;
  scaler: Scaler;
  /** The most bytes of picture the link to the host half carries in one reply. */
  imageBytes: number;
  /** Has the editor write its export (`.moc3` set, or only the motions) into a folder inside the open project's folder. */
  exportViaEditor(only: "motions" | undefined, into: string): Promise<{ dir: string; files: number }>;
  /** Writes files inside the open project's folder. */
  writeInProject(into: string, files: Files): Promise<{ dir: string }>;
  author?: string;
}

export const AUTHOR = "agent:moss";

const obj = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function toolError(e: unknown, mochi: MochiLike): ToolError {
  let shaped: unknown;
  try {
    shaped = mochi.errorJson?.(e);
  } catch {
    shaped = undefined;
  }
  // `errorJson` gives `{ error: { category, code, message, … } }`; a plain error gives its message.
  const inner = obj(obj(shaped).error ?? shaped);
  const message = typeof inner.message === "string" ? inner.message : e instanceof Error ? e.message : String(e);
  return { ...inner, message };
}

function intoOf(args: Record<string, unknown>): string {
  const into = args.into === undefined ? "export" : args.into;
  if (typeof into !== "string" || !isRelativeInside(into)) throw new Error("`into` is a folder inside the project's folder: a relative path with no `..`.");
  return into;
}

/** The files a movie render made, from whichever shape the renderer gives them (a map, a list of pairs, or an object). */
export function filesOfResult(result: unknown): Files {
  const files = obj(result).files;
  if (files instanceof Map) return [...files].map(([p, b]) => [String(p), b as Uint8Array]);
  if (Array.isArray(files)) return files.map((f) => [String((f as [unknown, unknown])[0]), (f as [unknown, Uint8Array])[1]]);
  return Object.entries(obj(files)).map(([p, b]) => [p, b as Uint8Array]);
}

async function setPoseThenSettle(mochi: MochiLike, pose: unknown): Promise<void> {
  if (pose !== undefined) mochi.setPose(obj(pose) as Record<string, number>);
  await mochi.settled();
}

export async function runPanelTool(req: PanelRequest, d: RunDeps): Promise<PanelReply> {
  const { mochi } = d;
  const args = obj(req.args);
  const author = d.author ?? AUTHOR;
  try {
    switch (req.tool) {
      case "mochi_status": {
        const history = mochi.history();
        return { ok: true, value: { revision: (await mochi.settled()).revision, transactions: Array.isArray(history) ? history.length : undefined, pose: mochi.pose(), selection: mochi.selection() } };
      }
      case "mochi_describe": {
        if (args.errorCodes === true) return { ok: true, value: mochi.errorCodes() };
        if (typeof args.schema === "string") return { ok: true, value: mochi.schema(args.schema) };
        if (typeof args.search === "string") return { ok: true, value: mochi.describe({ search: args.search }) };
        return { ok: true, value: typeof args.what === "string" ? mochi.describe(args.what) : mochi.describe() };
      }
      case "mochi_query":
        return { ok: true, value: typeof args.ref === "string" ? mochi.get(args.ref) : mochi.query(args.query ?? {}) };
      case "mochi_run": {
        if (typeof args.label !== "string" || !Array.isArray(args.commands)) return { ok: false, error: { message: "mochi_run takes a label and a list of commands.", category: "invalid_arguments" } };
        const options: Record<string, unknown> = { author };
        if (args.dryRun === true) options.dryRun = true;
        if (typeof args.expectRevision === "number") options.expectRevision = args.expectRevision;
        return { ok: true, value: await mochi.run(args.label, args.commands, options) };
      }
      case "mochi_undo":
        return { ok: true, value: mochi.undo(typeof args.steps === "number" ? args.steps : 1) };
      case "mochi_redo":
        return { ok: true, value: mochi.redo(typeof args.steps === "number" ? args.steps : 1) };
      case "mochi_history":
        return { ok: true, value: mochi.history() };
      case "mochi_diff":
        return { ok: true, value: typeof args.to === "number" ? mochi.diff(Number(args.from), args.to) : mochi.diff(Number(args.from)) };
      case "mochi_validate":
        return { ok: true, value: mochi.validate() };
      case "mochi_evaluate": {
        await setPoseThenSettle(mochi, args.pose);
        return { ok: true, value: mochi.evaluate() };
      }
      case "mochi_render": {
        await setPoseThenSettle(mochi, args.pose);
        const image = await fitImage(await mochi.screenshot(), { maxSide: typeof args.maxSide === "number" ? args.maxSide : undefined, maxBytes: d.imageBytes }, d.scaler);
        return imageReply(image, { pose: mochi.pose() });
      }
      case "mochi_sweep": {
        const values = Array.isArray(args.values) ? args.values.filter((v): v is number => typeof v === "number") : [];
        if (typeof args.parameter !== "string" || values.length < 1 || values.length > 16) return { ok: false, error: { message: "mochi_sweep takes a parameter and 1 to 16 values.", category: "invalid_arguments" } };
        const before = mochi.pose();
        const shots: string[] = [];
        try {
          for (const v of values) {
            mochi.setPose({ [args.parameter]: v });
            await mochi.settled();
            shots.push(await mochi.screenshot());
          }
        } finally {
          const original = before[args.parameter];
          if (original !== undefined) mochi.setPose({ [args.parameter]: original });
        }
        const columns = typeof args.columns === "number" ? args.columns : Math.ceil(Math.sqrt(shots.length));
        return imageReply(await sheetOf(shots, columns, { maxBytes: d.imageBytes }, d.scaler), { parameter: args.parameter, values, columns });
      }
      case "mochi_export": {
        const into = intoOf(args);
        const exported = (await mochi.export()) as { report?: unknown };
        const written = await d.exportViaEditor(args.motionsOnly === true ? "motions" : undefined, into);
        return { ok: true, value: { ...written, report: exported.report } };
      }
      case "mochi_export_movie": {
        const into = intoOf(args);
        if (typeof args.motion !== "string") return { ok: false, error: { message: "mochi_export_movie takes the motion's name.", category: "invalid_arguments" } };
        const settings: Record<string, unknown> = { motion: args.motion };
        for (const k of ["format", "width", "height", "fps", "background", "range"]) if (args[k] !== undefined) settings[k] = args[k];
        const result = await mochi.exportMovie(settings);
        const files = filesOfResult(result);
        const written = await d.writeInProject(into, files);
        const { files: _files, ...summary } = obj(result);
        return { ok: true, value: { ...summary, dir: written.dir, files: files.map(([name, bytes]) => ({ name, size: bytes.length })) } };
      }
    }
  } catch (e) {
    return { ok: false, error: toolError(e, mochi) };
  }
}

const imageReply = (image: ImagePart, value: Record<string, unknown>): PanelReply => ({ ok: true, value: { width: image.width, height: image.height, mimeType: image.mimeType, ...value }, images: [image] });
