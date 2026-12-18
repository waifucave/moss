// What the screen view takes from MOSS: the app's door for parts (`useCore`), the plugin API's streams, and the display as the engine says it.
import type { StreamsApi } from "@waifucave/moss-plugin-sdk";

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
export interface Core {
  call(method: string, params?: unknown): Promise<any>;
}
export type Streams = Pick<StreamsApi, "fromEngine" | "intoEngine">;

/** What the panel spot hands the component (the view reads none of it). */
export interface ScreenEntryProps {
  props?: { header?: HTMLElement | null };
}
