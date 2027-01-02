// What the preload gives the floating picture's page (core/float.ts), and nothing else of the app.
import type { RemoteDisplays, RemoteWatch } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { FromFloatPage, ToFloatPage } from "./main/float/controller";

export type FloatSaid = FromFloatPage | { op: "hand"; phase: "down" | "move" | "up"; how?: "move" | "size" };

export interface FloatBridge {
  /** Windows draws the window's corner itself; elsewhere the page does. */
  ownCorner: boolean;
  say(m: FloatSaid): void;
  onMessage(fn: (m: ToFloatPage) => void): void;
  /** The screen this window was opened for, and no other; `codecs`: what the page can decode beyond H.264 Baseline. */
  watch(codecs?: readonly string[]): Promise<RemoteWatch | RemoteDisplays>;
  write(session: string, bytes: Uint8Array): Promise<void>;
  consumed(session: string, bytes: number): void;
}
