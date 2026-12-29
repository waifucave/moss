// A bot's character at the top of its chat: a document of its own (`moss-figure://<id>/`), in which the bundled avatar plugin's part
// draws with the bundled renderer of the character's format. The character itself may come from any plugin's pack.

/** The plugin whose part stands there, and the bot's setting that names the character. */
export const FIGURE = { plugin: "moss/character", setting: "botFigure", none: "none", size: "botTopSize", component: "BotFigure", renderers: "moss.character.renderer" } as const;
/** The renderers built into that document. */
export const FIGURE_RENDERERS = ["moss/live2d", "moss/vrm"] as const;

export interface FigureInfo {
  id: string;
  bot: string;
  language: string;
  /** The renderers that are on: who draws which format. */
  renderers: { plugin: string; format: string; component: string }[];
}
export interface FigurePort {
  info(): Promise<FigureInfo>;
  api(plugin: string, method: string, params: unknown): Promise<unknown>;
  event(receive: (plugin: string, method: string, params: unknown) => void): void;
}
