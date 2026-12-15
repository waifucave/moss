// Pictures a tool returns: at most MAX_IMAGE_SIDE a side, and small enough for the link to the host half. The scaling
// itself is the browser's (`canvasScaler`); `fitImage` and `sheetOf` are the rules and take a `Scaler`.
import { MAX_IMAGE_SIDE, type ImagePart } from "../shared/protocol";

export interface Scaler {
  /** The size of a picture, as a data URL. */
  size(dataUrl: string): Promise<{ width: number; height: number }>;
  /** The picture at that size, in that format, as a data URL. */
  encode(dataUrl: string, width: number, height: number, type: "image/png" | "image/jpeg", quality?: number): Promise<string>;
  /** Pictures side by side in a grid, as one PNG data URL no larger than `maxSide` a side. */
  sheet(dataUrls: string[], columns: number, maxSide: number): Promise<string>;
}

const PREFIX = /^data:(image\/(?:png|jpeg));base64,/;

export function parseDataUrl(url: string): { mimeType: "image/png" | "image/jpeg"; data: string } {
  const m = PREFIX.exec(url);
  if (m === null) throw new Error("The editor gave a picture in a format this panel doesn't take.");
  return { mimeType: m[1] as "image/png" | "image/jpeg", data: url.slice(m[0].length) };
}

/** A picture fitted to `maxSide` and `maxBytes` (its base64 characters, which are what the link carries): the PNG when it
 *  fits, else a JPEG, smaller until it does. */
export async function fitImage(dataUrl: string, o: { maxSide?: number; maxBytes: number }, scaler: Scaler): Promise<ImagePart> {
  const maxSide = Math.min(o.maxSide ?? MAX_IMAGE_SIDE, MAX_IMAGE_SIDE);
  const { width, height } = await scaler.size(dataUrl);
  const k = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * k));
  const h = Math.max(1, Math.round(height * k));
  const asIs = k === 1 && PREFIX.exec(dataUrl)?.[1] === "image/png";
  const png = asIs ? dataUrl : await scaler.encode(dataUrl, w, h, "image/png");
  const part = parseDataUrl(png);
  if (part.data.length <= o.maxBytes) return { ...part, width: w, height: h };
  for (let side = Math.max(w, h); side >= 128; side = Math.floor(side * 0.75)) {
    const s = Math.min(1, side / Math.max(w, h));
    const jw = Math.max(1, Math.round(w * s));
    const jh = Math.max(1, Math.round(h * s));
    const jpeg = parseDataUrl(await scaler.encode(dataUrl, jw, jh, "image/jpeg", 0.8));
    if (jpeg.data.length <= o.maxBytes) return { ...jpeg, width: jw, height: jh };
  }
  throw new Error("The picture is too large for the link to the host half, even small; try again once the plugin channel is in use.");
}

/** One contact sheet of several pictures, fitted. */
export async function sheetOf(dataUrls: string[], columns: number, o: { maxBytes: number }, scaler: Scaler): Promise<ImagePart> {
  return fitImage(await scaler.sheet(dataUrls, columns, MAX_IMAGE_SIDE), { maxSide: MAX_IMAGE_SIDE, maxBytes: o.maxBytes }, scaler);
}

/** The browser's scaler: an `Image` and a canvas, in the document the panel is drawn in. */
export function canvasScaler(doc: Document = document): Scaler {
  const load = async (url: string): Promise<HTMLImageElement> => {
    const img = doc.createElement("img");
    img.src = url;
    await img.decode();
    return img;
  };
  const canvas = (w: number, h: number): { el: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const el = doc.createElement("canvas");
    el.width = w;
    el.height = h;
    const ctx = el.getContext("2d");
    if (ctx === null) throw new Error("No canvas to scale the picture with.");
    ctx.imageSmoothingQuality = "high";
    return { el, ctx };
  };
  return {
    async size(url) {
      const img = await load(url);
      return { width: img.naturalWidth, height: img.naturalHeight };
    },
    async encode(url, width, height, type, quality) {
      const img = await load(url);
      const { el, ctx } = canvas(width, height);
      ctx.drawImage(img, 0, 0, width, height);
      return el.toDataURL(type, quality);
    },
    async sheet(urls, columns, maxSide) {
      const imgs = await Promise.all(urls.map(load));
      const first = imgs[0];
      if (first === undefined) throw new Error("Nothing to put on a sheet.");
      const cols = Math.max(1, Math.min(columns, imgs.length));
      const rows = Math.ceil(imgs.length / cols);
      const k = Math.min(1, maxSide / Math.max(first.naturalWidth * cols, first.naturalHeight * rows));
      const cw = Math.max(1, Math.floor(first.naturalWidth * k));
      const ch = Math.max(1, Math.floor(first.naturalHeight * k));
      const { el, ctx } = canvas(cw * cols, ch * rows);
      imgs.forEach((img, i) => ctx.drawImage(img, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch));
      return el.toDataURL("image/png");
    },
  };
}
