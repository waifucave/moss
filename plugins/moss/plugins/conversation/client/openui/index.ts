// OpenUI Lang in a reply (the owner's "visual answers"): what other parts take from here.
// * A window that draws replies: `MarkdownText`'s `renderFence={openUIFence}` and `onAction` (the person's send);
//   the stylesheet's `.cl-conv-ui` rules (client/styles.css) dress it.
// * The engine, for a bot's instructions: `visualAnswersPrompt()` from `./catalog` alone (no React in it).
export { openUIFence, OpenUIBlock, drawable } from "./Block";
export { FENCE_TAG, visualAnswersPrompt, catalog } from "./catalog";
export { library } from "./library";
export { TurnLiveContext, VisualPressContext, useVisualPress, type VisualPress } from "./press";
export { AccentContext } from "./block-context";
export { COLOUR_NAMES, colourName, seriesColours, type ColourName } from "./palette";
