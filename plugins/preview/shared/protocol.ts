// What the host half and the panel say to each other, and the names the manifest and the tool's commands share.

/** The download's name in `moss.json` and the program it gives (the archive's top folder is served as its root). */
export const DOWNLOAD = "baguette";
export const BAGUETTE = "download:baguette/Baguette";
export const XCRUN = "xcrun";
/** Why there is no list of simulators when xcrun didn't answer in its time: the Mac is busy, nothing is missing. */
export const NO_ANSWER = "xcrun gave no answer in time";
/** The system's property-list reader, for a device type's `mainScreenScale`. */
export const PLUTIL = "plutil";
/** The system's picture tool: an agent's picture is turned as the screen is and made one pixel to a point. */
export const SIPS = "sips";
/** The byte stream the host half opens to the panel: baguette's AVCC chunks, as they came. */
export const FRAMES_STREAM = "frames";
/** The stream's picture is in pixels, the tool's touches in points. An iPhone's screen is three pixels to a point, an iPad's two; a device whose
 *  type isn't known is read as an iPhone. */
export const DEFAULT_PIXELS_PER_POINT = 3;
export const PIXELS_PER_POINT_BY_FAMILY: Readonly<Record<string, number>> = { iPhone: 3, iPad: 2 };
/** The keys the panel sends as the tool's `key` (W3C `KeyboardEvent.code`): what a field needs besides text. */
export const KEY_CODES = ["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
/** The text one `type` carries, in characters. */
export const TYPE_MAX = 1024;

/** A simulator as `simctl` lists it. */
/** `points`: the screen's size in points, from the profile's `mainScreenWidth` and `mainScreenHeight` over its scale (only when the profile was read).
 *  A touch is converted by the picture's ACTUAL size against it, so it doesn't depend on how the stream is scaled.
 *  `scale`: pixels to a point. `scaleSource` says where it came from: the device type's own `mainScreenScale` (`profile`, read with plutil from its
 *  profile.plist), else its product family's usual (`productFamily`), else the default for a type simctl couldn't name. */
export interface Device { udid: string; name: string; state: string; runtime: string; scale: number; radius?: number; scaleSource: "profile" | "productFamily" | "default"; points?: { width: number; height: number } }

export type ToolState =
  | { kind: "ready" }
  /** This computer is not a Mac (the tool is for macOS only): nothing here can be fetched or run. */
  | { kind: "mac-only" }
  | { kind: "needs-tool"; state: "absent" | "fetching" | "failed"; size: number; got?: number; error?: string };

/** `problem`: why the list of simulators is empty when xcrun could not give it (Xcode isn't on this computer). */
export type StatusAnswer = { tool: ToolState; devices: Device[]; problem?: string };

/** `open`'s answer: the screen is on its way over the `frames` stream, or why it is not. */
export type OpenAnswer =
  | { kind: "streaming"; udid: string; liveInput?: boolean; turn?: string }
  | { kind: "needs-tool"; state: "absent" | "fetching" | "failed"; size: number; error?: string }
  | { kind: "cannot-stream"; message: string }
  | { kind: "failed"; message: string };

/** A short answer of a command run on the simulator. */
export type Done = { ok: true } | { ok: false; message: string };

/** A touch as the panel sends it: a point of the picture, in the picture's own pixels, and the picture's size. */
export interface PicturePoint { udid: string; x: number; y: number; frameWidth: number; frameHeight: number }
export interface PictureSwipe { udid: string; fromX: number; fromY: number; toX: number; toY: number; frameWidth: number; frameHeight: number }

/** The host half tells the panel the tool's run ended (its exit code, when the engine gave one). */
export const ENDED_EVENT = "preview.ended";
/** How a run ended: its exit code, or (code null) the signal that ended it; both null when the engine didn't say; `why` when the engine cut the run short (another attach, a stop). */
export interface EndedEvent { owner?: string; udid: string; code: number | null; signal: string | null; why?: string }

/** The host half tells the panel what an agent does on the simulator: how the picture is turned, and where a touch is (parts of the unturned
 *  picture's width and height, one for each finger), until it is up. */
export const AGENT_EVENT = "preview.agent";
export interface AgentEvent { udid: string; turn?: string; touch?: { points: { x: number; y: number }[]; up: boolean } }
