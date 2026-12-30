// A bot's character at the top of its chat: a document of its own (`moss-figure://<id>/`), in which the part a plugin puts at `bot.head`
// draws, with the parts other plugins put at the spots it declares (a renderer for each format). Which plugins those are is read from the
// engine's list each time; none is named here.
import type { StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";

/** The spot a plugin's part takes at the top of a bot's chat. */
export const HEAD_SPOT = "bot.head";

/** One plugin's part in the document: its built module and styles, as the document's own addresses. */
export interface FigurePart {
  plugin: string;
  spot: string;
  key?: string;
  entry: string;
  component: string;
  module: string;
  css: string[];
  strings: StringTable;
}
export interface FigureInfo {
  id: string;
  bot: string;
  /** Not to be shown: it only makes the bot's portrait. */
  still?: true;
  /** Shown small in the sidebar, at a low rate. */
  small?: true;
  head: FigurePart;
  /** What fills the spots the head declares. */
  parts: FigurePart[];
}
export interface FigurePort {
  info(): Promise<FigureInfo>;
  api(plugin: string, method: string, params: unknown): Promise<unknown>;
  event(receive: (plugin: string, method: string, params: unknown) => void): void;
}
