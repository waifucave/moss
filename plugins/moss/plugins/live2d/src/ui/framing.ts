// How a Live2D figure is framed in its box: by what is drawn, not by the model's canvas rectangle. A model's canvas has
// margins (and room for a long hair or a tail) that are empty; fitting it whole leaves the figure small and low, and a theme
// that asks for a waist crop (`--moss-avatar-crop`, `--moss-avatar-headroom`, as the 3D figure's reads them) gets nothing.
// Pure and small, so it is tested with plain numbers; the view (Mochi2D) is asked only for the drawn boxes and the scale.

/** A box in model units, y up. */
export interface Box { minX: number; minY: number; maxX: number; maxY: number }

/** The part of the figure the box shows, from the top: `show` of its height (0.56: to the waist), with `headroom` of its height above the head. */
export interface Crop { show: number; headroom: number; /** Head and shoulders, by where the eyes are; `show` where the model has none. */ bust?: true; /** With `bust`: the face and a little more, for a circle. */ face?: true; /** Its lowest part shown lies on the box's lower edge, however wide the box is (`--moss-avatar-anchor: bottom`). */ foot?: true }

/** What the runtime says about what it draws: which drawables are there, which are shown, and each one's box. */
export interface DrawnRuntime {
  model: { meshes: { ids: readonly string[] } };
  instance: { drawableVisible: ArrayLike<number>; drawableOpacity: ArrayLike<number> };
  drawableBounds(id: string): Box | null;
}

/** The union of the boxes of the drawables that are shown now (visible, opacity above 0, a box with some size), or null while nothing is. */
export function drawnBounds(rt: DrawnRuntime): Box | null {
  const ids = rt.model.meshes.ids;
  let out: Box | null = null;
  for (let i = 0; i < ids.length; i++) {
    if (!rt.instance.drawableVisible[i] || !(rt.instance.drawableOpacity[i]! > 0.01)) continue;
    const b = rt.drawableBounds(ids[i]!);
    if (!b || !Number.isFinite(b.minX + b.minY + b.maxX + b.maxY) || b.maxX <= b.minX || b.maxY <= b.minY) continue;
    out = out === null ? { ...b } : { minX: Math.min(out.minX, b.minX), minY: Math.min(out.minY, b.minY), maxX: Math.max(out.maxX, b.maxX), maxY: Math.max(out.maxY, b.maxY) };
  }
  return out;
}

/** The crop a stage's CSS asks for (`--moss-avatar-crop`: 0.2 to 1; `--moss-avatar-headroom`: 0 to 0.6, else 0.03), or undefined when it asks for none. */
export function readCrop(style: { getPropertyValue(name: string): string }): Crop | undefined {
  const num = (n: string): number => Number.parseFloat(style.getPropertyValue(n));
  const show = num("--moss-avatar-crop");
  // `--moss-avatar-framing: bust` alone: head and shoulders, as the 3D figure's; `face`: the face and a little more, to about the collar.
  if (!(Number.isFinite(show) && show >= 0.2 && show <= 1)) {
    const mode = style.getPropertyValue("--moss-avatar-framing").trim();
    return mode === "face" ? { show: 0.4, headroom: 0.02, bust: true, face: true } : mode === "bust" ? { show: 0.5, headroom: 0.02, bust: true } : undefined;
  }
  const headroom = num("--moss-avatar-headroom");
  return { show, headroom: Number.isFinite(headroom) && headroom >= 0 && headroom <= 0.6 ? headroom : 0.03, ...(style.getPropertyValue("--moss-avatar-anchor").trim() === "bottom" ? { foot: true as const } : {}) };
}

/** The view that shows `crop` of the drawn figure `drawn` in a canvas of `px` CSS pixels, as Mochi2D's `setView` takes it (relative to the fitted view whose scale is `atFit` pixels per model unit). */
export function frameFor(drawn: Box, canvas: { left: number; right: number; bottom: number; top: number }, crop: Crop, px: { width: number; height: number }, atFit: number): { zoom: number; x: number; y: number } | null {
  const h = drawn.maxY - drawn.minY, w = drawn.maxX - drawn.minX;
  if (!(h > 0 && w > 0 && px.width > 0 && px.height > 0 && atFit > 0)) return null;
  const top = drawn.maxY + h * crop.headroom;
  const bottom = drawn.maxY - h * crop.show;
  // The scale that shows that much of the height; never so large that the figure's width leaves the box.
  const scale = Math.min(px.height / (top - bottom), (px.width * 0.98) / w);
  // The top stays where it was asked for; a width-limited figure shows more below it, not less above.
  const centreY = crop.foot === true ? bottom + px.height / scale / 2 : top - px.height / scale / 2;
  const centreX = (drawn.minX + drawn.maxX) / 2;
  return { zoom: scale / atFit, x: centreX - (canvas.left + canvas.right) / 2, y: centreY - (canvas.top + canvas.bottom) / 2 };
}

/** What reads where the eyes are: the evaluator of a model, set and read directly. The next step of the figure sets every value again. */
export interface EyesRuntime {
  instance: {
    parameterValues: ArrayLike<number>;
    drawableVertices: readonly ArrayLike<number>[];
    parameterIndex(id: string): number;
    setParameter(index: number, value: number): void;
    evaluate(): void;
  };
}

/** The box around both eyes: what moves when they shut (`ParamEyeLOpen`, `ParamEyeROpen`, the names every Cubism model gives them). A model's
 *  proportions, its hair and what it holds say nothing about where its head is; its eyes do. Null for a model without them. */
export function eyesBox({ instance: it }: EyesRuntime): Box | null {
  const eyes = ["ParamEyeLOpen", "ParamEyeROpen"].map((id) => it.parameterIndex(id)).filter((i) => i >= 0);
  if (eyes.length === 0) return null;
  const was = eyes.map((i) => it.parameterValues[i]!);
  const at = (v: number): Float32Array[] => { for (const i of eyes) it.setParameter(i, v); it.evaluate(); return it.drawableVertices.map((d) => Float32Array.from(d)); };
  const open = at(1), shut = at(0);
  eyes.forEach((i, n) => it.setParameter(i, was[n]!));
  it.evaluate();
  let out: Box | null = null;
  for (let d = 0; d < open.length; d++) {
    const a = open[d]!, b = shut[d]!;
    for (let i = 0; i + 1 < a.length; i += 2) {
      if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) < 1e-6) continue;
      const x = a[i]!, y = a[i + 1]!;
      out = out === null ? { minX: x, maxX: x, minY: y, maxY: y } : { minX: Math.min(out.minX, x), maxX: Math.max(out.maxX, x), minY: Math.min(out.minY, y), maxY: Math.max(out.maxY, y) };
    }
  }
  return out !== null && out.maxX > out.minX ? out : null;
}

/** Where a pack says its character's face is (`face`): its middle, from the drawing's left and top, and its width, as shares of the drawing. */
export interface FacePlace { x: number; y: number; width: number }
export function readFace(v: unknown): FacePlace | undefined {
  const f = v as FacePlace | null | undefined;
  const share = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;
  return f !== null && typeof f === "object" && share(f.x) && share(f.y) && share(f.width) && f.width >= 0.01 ? { x: f.x, y: f.y, width: f.width } : undefined;
}
/** A face's width in widths of both eyes, and how far its middle is under them. */
const FACE_WIDTH = 1.5;
const FACE_DROP = 0.1;
/** The eyes of a character whose pack says where its face is. */
export function eyesFrom(face: FacePlace, drawn: Box): Box {
  const w = (face.width * (drawn.maxX - drawn.minX)) / FACE_WIDTH, x = drawn.minX + face.x * (drawn.maxX - drawn.minX), y = drawn.maxY - face.y * (drawn.maxY - drawn.minY) + w * FACE_DROP;
  return { minX: x - w / 2, maxX: x + w / 2, minY: y, maxY: y };
}

/** How high what is shown stands, in widths of both eyes: a face with its hair down to the collar, or the head with the shoulders and the chest;
 *  and how far its top is over the eyes, the hair included. */
export const FACE_HEIGHT = 2.8;
export const BUST_HEIGHT = 4.2;
export const BUST_TOP = 1.6;

/** The view that shows that much around `eyes`, the head in the middle; hair and hands may go out at the sides. Never more above than what is drawn. */
export function bustFor(eyes: Box, drawn: Box, canvas: { left: number; right: number; bottom: number; top: number }, px: { width: number; height: number }, atFit: number, height = BUST_HEIGHT): { zoom: number; x: number; y: number } | null {
  const w = eyes.maxX - eyes.minX;
  if (!(w > 0 && px.width > 0 && px.height > 0 && atFit > 0)) return null;
  const top = Math.min((eyes.minY + eyes.maxY) / 2 + w * BUST_TOP, drawn.maxY + w * 0.05);
  const scale = px.height / (w * height);
  return { zoom: scale / atFit, x: (eyes.minX + eyes.maxX) / 2 - (canvas.left + canvas.right) / 2, y: top - (w * height) / 2 - (canvas.top + canvas.bottom) / 2 };
}
