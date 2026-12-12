// What the host half and the panel say to each other, and the names the manifest and the tool's commands share.

/** The download's name in `moss.json` and the program it gives (the archive's top folder is served as its root). */
export const DOWNLOAD = "baguette";
export const BAGUETTE = "download:baguette/Baguette";
export const XCRUN = "xcrun";
/** The byte stream the host half opens to the panel: baguette's AVCC chunks, as they came. */
export const FRAMES_STREAM = "frames";
/** The iPhone's screen is three pixels to a point; the stream's picture is in pixels, the tool's touches in points. */
export const PIXELS_PER_POINT = 3;
/** The text one `type` carries, in characters. */
export const TYPE_MAX = 1024;

/** A simulator as `simctl` lists it. */
export interface Device { udid: string; name: string; state: string; runtime: string }

export type ToolState =
  | { kind: "ready" }
  | { kind: "needs-tool"; state: "absent" | "fetching" | "failed"; size: number; got?: number; error?: string };

export type StatusAnswer = { tool: ToolState; devices: Device[] };

/** `open`'s answer: the screen is on its way over the `frames` stream, or why it is not. */
export type OpenAnswer =
  | { kind: "streaming"; udid: string }
  | { kind: "needs-tool"; state: "absent" | "fetching" | "failed"; size: number; error?: string }
  | { kind: "cannot-stream"; message: string }
  | { kind: "failed"; message: string };

/** A short answer of a command run on the simulator. */
export type Done = { ok: true } | { ok: false; message: string };

/** A touch as the panel sends it: a point of the picture, in the picture's own pixels, and the picture's size. */
export interface PicturePoint { udid: string; x: number; y: number; frameWidth: number; frameHeight: number }
export interface PictureSwipe { udid: string; fromX: number; fromY: number; toX: number; toY: number; frameWidth: number; frameHeight: number }
