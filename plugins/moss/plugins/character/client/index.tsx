// The avatar plugin's client entry (spec revision 19, G7: the platform has no avatar; this bundled plugin is one figure at a
// time): `FigurePanel` fills a panel of its own beside every session, `FigureOnScreen` is its window on the screen (none
// until the person turns it on, for themselves or for a bot), and `FigureSettings` is its Settings section, where the person picks the figure.
// `BotFigure` is a bot's own at the top of its chat, which MOSS hosts itself. The entry imports no CSS: `client.css` lists the stylesheet.
export { FigurePanel } from "./places";
export { BotFigure } from "./head";
export { FigureOnScreen } from "./screen";
export { FigureSettings } from "./settings";
