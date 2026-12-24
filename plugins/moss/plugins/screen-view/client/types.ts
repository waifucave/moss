// What the screen view takes from MOSS: the app's door for parts (`useCore`), the plugin API's streams, and the display as the engine says it.

/** A display of another computer (`ScreenDisplay` in the protocol's `screen.ts`): points are the operating system's layout units. */
export interface Display {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
  scale: number;
  main: boolean;
  /** The kind of computer it is on (`os` of its display list); none: a Mac. */
  os?: "macos" | "windows" | "linux";
}
/** One of the person's computers, as `computers.list` says it. */
export interface Environment {
  name: string;
  state: string;
  hasDisplay: boolean;
  /** How it is reached; `self`: this one. */
  link?: string;
}
export interface Core {
  call(method: string, params?: unknown): Promise<any>;
}
/** The plugin API's two stream calls. Written out: MOSS's own window has this view too, and the SDK's root index is not for a window. */
export interface Streams {
  fromEngine(name: string): Promise<ReadableStream<Uint8Array>>;
  intoEngine(name: string): Promise<WritableStream<Uint8Array>>;
}

/** What the panel spot hands the component (the view reads none of it). */
export interface ScreenEntryProps {
  props?: {
    header?: HTMLElement | null;
    /** Says which screen the view shows now, for the panel's sign that floats it (MOSS Code's shell). */
    onShown?: (shown: { computer: string; display: Pick<Display, "id" | "width" | "height" | "os"> } | undefined) => void;
    /** It floats in the small window now: the view lets go of it and says where it is. */
    floating?: boolean;
    /** The screen the small window gave back: it is watched here again. */
    pick?: { computer: string; display?: Pick<Display, "id" | "width" | "height" | "os">; n: number };
  };
}
