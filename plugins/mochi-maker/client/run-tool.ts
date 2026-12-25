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
  exportViaEditor(only: "motions" | undefined, into: string): Promise<{ dir: string; files: string[] }>;
  /** The open project as the editor has it: its name, the folder it is saved in, if any, and whether it has unsaved changes. */
  about?(): { name?: string; folder: string | null; unsaved?: boolean };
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

/** Runs `body` with parameters of the pose set, and puts back those it set, once `body` has what it came for: a look leaves the person's pose
 *  as it was. One the person has moved in the meantime is left where they put it. */
async function posed<T>(mochi: MochiLike, body: (set: (values: Record<string, number>) => Promise<void>) => Promise<T>): Promise<T> {
  const before = mochi.pose();
  let ours: Record<string, number> = {};
  try {
    return await body(async (values) => {
      mochi.setPose(values);
      const now = mochi.pose();
      ours = Object.fromEntries(Object.entries(now).filter(([k, v]) => before[k] !== v));
      await mochi.settled();
    });
  } finally {
    const now = mochi.pose();
    const back = Object.fromEntries(Object.entries(ours).filter(([k, v]) => now[k] === v && before[k] !== undefined).map(([k]) => [k, before[k]!]));
    if (Object.keys(back).length > 0) mochi.setPose(back);
  }
}

/** An export goes into a folder inside the project's own: without one it is refused before anything is worked out. */
const noFolder = (d: RunDeps): ToolError | undefined => (d.about?.().folder === null ? { message: "Save the project to a folder first (File › Save): an export goes into a folder inside it.", category: "no_folder" } : undefined);

/** The narrowest view a picture is taken of. */
export const VIEW_MIN = 32;
/** A picture of a view with no room to draw in shows nothing: said so, never handed over as a picture of the model. */
async function drawn(shot: string, scaler: Scaler): Promise<string> {
  const { width, height } = await scaler.size(shot);
  if (Math.min(width, height) < VIEW_MIN) throw new Error(`The editor's view is ${width} x ${height} pixels, too small to show the model: ask the person to make the Mochi Maker panel wider.`);
  return shot;
}

export async function runPanelTool(req: PanelRequest, d: RunDeps): Promise<PanelReply> {
  const { mochi } = d;
  const args = obj(req.args);
  const author = d.author ?? AUTHOR;
  try {
    switch (req.tool) {
      case "mochi_status": {
        const history = mochi.history();
        return { ok: true, value: { ...d.about?.(), revision: (await mochi.settled()).revision, transactions: Array.isArray(history) ? history.length : undefined, pose: mochi.pose(), selection: mochi.selection() } };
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
        return { ok: true, value: await posed(mochi, async (set) => {
          await set(obj(args.pose) as Record<string, number>);
          return mochi.evaluate();
        }) };
      }
      case "mochi_render": {
        const { shot, pose } = await posed(mochi, async (set) => {
          await set(obj(args.pose) as Record<string, number>);
          return { shot: await drawn(await mochi.screenshot(), d.scaler), pose: mochi.pose() };
        });
        const image = await fitImage(shot, { maxSide: typeof args.maxSide === "number" ? args.maxSide : undefined, maxBytes: d.imageBytes }, d.scaler);
        return imageReply(image, { pose });
      }
      case "mochi_sweep": {
        const values = Array.isArray(args.values) ? args.values.filter((v): v is number => typeof v === "number") : [];
        if (typeof args.parameter !== "string" || values.length < 1 || values.length > 16) return { ok: false, error: { message: "mochi_sweep takes a parameter and 1 to 16 values.", category: "invalid_arguments" } };
        const parameter = args.parameter;
        const shots = await posed(mochi, async (set) => {
          const out: string[] = [];
          for (const v of values) {
            await set({ [parameter]: v });
            out.push(await drawn(await mochi.screenshot(), d.scaler));
          }
          return out;
        });
        const columns = typeof args.columns === "number" ? args.columns : Math.ceil(Math.sqrt(shots.length));
        return imageReply(await sheetOf(shots, columns, { maxBytes: d.imageBytes }, d.scaler), { parameter: args.parameter, values, columns });
      }
      case "mochi_export": {
        const into = intoOf(args), missing = noFolder(d);
        if (missing !== undefined) return { ok: false, error: missing };
        const exported = (await mochi.export()) as { report?: unknown };
        const written = await d.exportViaEditor(args.motionsOnly === true ? "motions" : undefined, into);
        return { ok: true, value: { ...written, report: exported.report } };
      }
      case "mochi_export_movie": {
        const into = intoOf(args);
        if (typeof args.motion !== "string") return { ok: false, error: { message: "mochi_export_movie takes the motion's name.", category: "invalid_arguments" } };
        if (args.range !== undefined && args.range !== "scene" && args.range !== "workArea") return { ok: false, error: { message: "range is scene (the whole motion) or workArea; it can't be given in seconds. Nothing was exported.", category: "invalid_arguments" } };
        const missing = noFolder(d);
        if (missing !== undefined) return { ok: false, error: missing };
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
