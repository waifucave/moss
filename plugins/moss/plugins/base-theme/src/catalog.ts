// The tokens MOSS's base theme sets (spec §5.5). Lane B's catalog in `packages/plugin-sdk`
// (`src/catalogs/tokens.ts`) is the source of truth: these are its names, its grammar and its CSS
// property mapping, mirrored here until the parts import the SDK. The base theme must give every token
// a value in both appearances.
//
// Names: dot-separated segments of lowercase letters and digits, each starting with a letter
// (`color.text.muted`). A token is a CSS custom property inside the part a theme dresses: `--moss-`
// and the name with its dots as hyphens (`--moss-color-text-muted`). A plugin's own tokens live under
// the reserved group `plugin`: `plugin.<top-level id>.<name>`; the hyphens an id may hold become
// underscores (`plugin.mcp-blender.glow` → `--moss-plugin-mcp_blender-glow`), so the map stays one to
// one and no plugin can ever name a catalog token.
//
// `card.*` is the set sealed approval frames take (spec §5.5); keep it self-contained: a card value
// never derives from another token, so restyling the accent never silently restyles approval cards.

export type TokenType =
  | "color"
  | "dimension"
  | "fontFamily"
  | "fontWeight"
  | "number"
  | "duration"
  | "easing"
  | "shadow"
  /** A CSS background: a colour or a gradient. */
  | "paint";

export interface TokenSpec {
  readonly name: string;
  readonly type: TokenType;
  readonly doc: string;
}

const t = (name: string, type: TokenType, doc: string): TokenSpec => ({ name, type, doc });

export const TOKENS: readonly TokenSpec[] = [
  // Planes.
  t("color.canvas", "color", "The base plane: the sidebar and the app's background."),
  t("color.surface", "color", "The content plane: the conversation and settings pages."),
  t("color.raised", "color", "One step above the content: tool output, inner cards, code blocks."),
  t("color.control", "color", "Small controls: chips, toggle tracks, icon circles."),
  t("color.float", "color", "Anything floating above content: menus, popovers, palettes."),
  t("color.hairline", "color", "Dividers and rims on the canvas and the content plane."),
  t("color.hairline.raised", "color", "The same rule drawn on raised and control surfaces."),
  t("color.hover", "color", "A row's fill under the pointer."),
  t("color.selected", "color", "A selected row's fill. Navigation stays neutral: never the accent."),
  // Text.
  t("color.text", "color", "Body text."),
  t("color.text.secondary", "color", "Sidebar and secondary text."),
  t("color.text.muted", "color", "Quiet meta: timestamps, labels, trailing words."),
  t("color.text.placeholder", "color", "A field's placeholder."),
  t("color.text.inverse", "color", "Text on a text-coloured fill."),
  // Accent and meaning.
  t("color.accent", "color", "The accent as the OS gives it: focus, marks, a checkbox, small controls. Filled controls take `color.accent.fill`. May be \"system\": the OS accent colour."),
  t("color.accent.fill", "color", "Filled controls: primary actions, the send button, a toggle's on state. \"system\": the accent darkened in its own hue until white text reads at 4.5:1."),
  t("color.accent.text", "color", "The accent carrying text, at 4.5:1 or more on the content plane."),
  t("color.accent.soft", "color", "A wash of the accent: a chosen chip, a highlighted mention."),
  t("color.accent.contrast", "color", "Labels and glyphs on `color.accent.fill`, at 4.5:1 or more (`auto` resolves it: white on the darkened fill)."),
  t("color.accent.glyph", "color", "Glyphs on the raw `color.accent` (✓, a dot), at 3:1 or more (`auto` resolves it)."),
  t("color.accent.ink", "color", "The theme's dark ink for glyphs on an accent, where white falls short of 3:1 (black where it does too)."),
  t("color.attention", "color", "Needs you: a waiting card, a question for the user."),
  t("color.attention.text", "color", "Attention carrying text."),
  t("color.danger", "color", "Errors and actions that destroy something."),
  t("color.success", "color", "Done, connected, running."),
  t("color.diff.added", "color", "Lines a diff adds."),
  t("color.diff.removed", "color", "Lines a diff removes."),
  t("color.focus", "color", "The keyboard focus ring."),
  // Messages.
  t("bubble.user.background", "color", "The user's own message."),
  t("bubble.user.text", "color", "Text in the user's message."),
  t("bubble.bot.background", "color", "The bot's message. Clear by default: replies sit on the content plane."),
  t("bubble.bot.rim", "color", "The bot's message rim."),
  t("bubble.bot.text", "color", "Text in the bot's message."),
  t("bubble.radius", "dimension", "A message bubble's corner."),
  // The composer.
  t("composer.background", "color", "The composer's face."),
  t("composer.rim", "color", "The composer's hairline."),
  t("composer.text", "color", "What the user types."),
  t("composer.placeholder", "color", "The composer's placeholder."),
  t("composer.radius", "dimension", "The composer's corner."),
  t("composer.controls.inside", "number", "1 sets the row under the text inside the composer's box: the approval level and the model at its start, send at its end. 0 keeps that row under the box, send beside the text."),
  // Where a finished reply's own add-ons sit.
  t("conversation.extra.inline", "number", "1 sets a finished reply's add-ons (`conversation.message.extra`) in the row of its actions, after copy; 0 keeps them under the reply."),
  // Sealed approval cards: the only tokens their frames take.
  t("card.background", "color", "An approval card's face."),
  t("card.text", "color", "What the card asks."),
  t("card.muted", "color", "The card's meta: the environment, the tool."),
  t("card.rim", "color", "The card's rim."),
  t("card.radius", "dimension", "The card's corner."),
  t("card.padding", "dimension", "The card's inset."),
  t("card.approve.background", "color", "The approve button. May be \"system\": the OS accent colour."),
  t("card.approve.text", "color", "The approve button's label and glyph (`auto` resolves it at 4.5:1)."),
  t("card.deny.background", "color", "The deny button."),
  t("card.deny.text", "color", "The deny button's label."),
  t("card.button.radius", "dimension", "The approve and deny buttons' corner."),
  t("card.button.maxwidth", "dimension", "The widest an approve or deny button gets (120px to 1200px): a longer label wraps inside the button, so its end is read."),
  t("card.font.family", "fontFamily", "The card's face."),
  t("card.font.size", "dimension", "The card's text size."),
  // Type.
  t("font.sans", "fontFamily", "The interface and body face: each OS's own."),
  t("font.serif", "fontFamily", "The serif accent."),
  t("font.mono", "fontFamily", "Code, paths and ids."),
  t("font.display", "fontFamily", "Bot names, greetings and the wordmark."),
  t("font.size.tiny", "dimension", "Timestamps and micro-labels."),
  t("font.size.caption", "dimension", "Small meta."),
  t("font.size.label", "dimension", "Labels."),
  t("font.size.control", "dimension", "Sidebar rows and controls."),
  t("font.size.body", "dimension", "Body text and typing."),
  t("font.size.code", "dimension", "Code, commands and paths in running text."),
  t("font.size.large", "dimension", "Large controls."),
  t("font.size.heading", "dimension", "Headings in a pane."),
  t("font.size.title", "dimension", "A page's title."),
  t("font.size.display", "dimension", "A greeting."),
  t("font.weight.regular", "fontWeight", "Regular."),
  t("font.weight.medium", "fontWeight", "Medium."),
  t("font.weight.semibold", "fontWeight", "Semibold."),
  t("font.weight.bold", "fontWeight", "Bold."),
  t("font.line.body", "number", "Body line height."),
  t("font.line.tight", "number", "Line height for one-line labels and headings."),
  // Shape and space.
  t("radius.small", "dimension", "Small corners: chips, rows."),
  t("radius.medium", "dimension", "Medium corners: buttons, fields."),
  t("radius.large", "dimension", "Large corners: panels, inner cards."),
  t("radius.huge", "dimension", "The largest corners: sheets."),
  t("radius.round", "dimension", "A capsule's end."),
  t("space.xs", "dimension", "4 on the grid."),
  t("space.s", "dimension", "8 on the grid."),
  t("space.m", "dimension", "12 on the grid."),
  t("space.l", "dimension", "16 on the grid."),
  t("space.xl", "dimension", "24 on the grid."),
  t("space.xxl", "dimension", "32 on the grid."),
  t("shadow.raised", "shadow", "A raised block's shadow."),
  t("shadow.float", "shadow", "Something floating: a menu, a popover."),
  // Controls, states, the focus ring and icons (the SDK catalog's names; its docs name each value's source selector).
  t("control.button.height", "dimension", "A button's height."),
  t("control.button.padding", "dimension", "A button's horizontal padding."),
  t("control.button.radius", "dimension", "A button's corner."),
  t("control.input.height", "dimension", "An input's height."),
  t("control.input.padding", "dimension", "An input's horizontal padding."),
  t("control.input.radius", "dimension", "An input's corner."),
  t("control.tab.height", "dimension", "A tab's height."),
  t("control.tab.padding", "dimension", "A tab's horizontal padding."),
  t("control.tab.radius", "dimension", "A tab's corner."),
  t("control.toolbar.height", "dimension", "A toolbar's height."),
  t("control.toolbar.padding", "dimension", "A toolbar's horizontal padding."),
  t("control.toolbar.radius", "dimension", "A toolbar's corner."),
  t("state.hover.background", "color", "A control's hover fill."),
  t("state.hover.text", "color", "A control's hover text."),
  t("state.pressed.background", "color", "A control's pressed fill."),
  t("state.pressed.text", "color", "A control's pressed text."),
  t("state.selected.background", "color", "A control's selected fill."),
  t("state.selected.text", "color", "A control's selected text."),
  t("focus.ring.color", "color", "The focus ring's color."),
  t("focus.ring.width", "dimension", "The focus ring's width."),
  t("focus.ring.offset", "dimension", "The focus ring's offset."),
  t("line.width", "dimension", "A separator's width."),
  t("icon.size", "dimension", "The icon grid."),
  t("icon.stroke", "number", "An icon's stroke on that grid."),
  t("icon.size.bar", "dimension", "An icon in the bar and a panel's header."),
  t("icon.stroke.bar", "number", "That icon's stroke."),
  t("icon.size.small", "dimension", "A small icon in a row or a tab."),
  // Motion.
  t("motion.fast", "duration", "A hover, a press."),
  t("motion.medium", "duration", "A state change."),
  t("motion.slow", "duration", "A part arriving."),
  t("motion.easing", "easing", "The default ease."),
  t("motion.spring.response", "number", "The surfaces' spring: seconds per oscillation."),
  t("motion.spring.damping", "number", "The surfaces' spring: damping fraction."),
  // The island and the Dispatch pill: black liquid shells over any desktop, dark whatever the
  // appearance (docs/claude/island.md, the Swift reference).
  t("island.surface", "color", "The island's black."),
  t("island.rim", "color", "A floating island card's hairline rim."),
  t("island.text", "color", "The island's words."),
  t("island.muted", "color", "The island's quiet words."),
  t("island.faint", "color", "The island's faintest words: positions, hints."),
  t("island.attention", "color", "Waiting for you: the hand and its count."),
  t("island.accept", "color", "The ✓ circle."),
  t("island.accept.text", "color", "The ✓ glyph."),
  t("island.refuse", "color", "The ✕ circle."),
  t("island.refuse.text", "color", "The ✕ glyph."),
  t("island.working", "color", "The working bolt."),
  t("island.success", "color", "A status that is well: running, connected."),
  t("island.danger", "color", "A status that is not: an error, a force quit."),
  t("island.option", "color", "An option row's fill."),
  t("island.option.hover", "color", "An option row's fill under the pointer."),
  t("island.card", "color", "An inner card inside the open island: a Needs-you request."),
  t("island.card.rim", "color", "That inner card's rim."),
  t("island.shadow", "shadow", "A floating island card's shadow."),
  t("pill.surface", "color", "The Dispatch pill's black."),
  t("pill.rim", "color", "The pill's hairline rim."),
  t("pill.text", "color", "What the user types into the pill."),
  t("pill.muted", "color", "The pill's quiet words."),
  t("pill.placeholder", "color", "The compact pill's placeholder."),
  t("pill.placeholder.typing", "color", "The typing pill's placeholder."),
  t("pill.send", "color", "The send and stop circle."),
  t("pill.send.glyph", "color", "The send and stop glyph."),
  t("pill.accessory", "color", "The ↗ and ⋯ circles."),
  t("pill.attention", "color", "A card's kind glyph; a child that needs you."),
  t("pill.accept", "color", "The ✓ circle on a pill card."),
  t("pill.accept.text", "color", "The ✓ glyph on a pill card."),
  t("pill.success", "color", "A child agent that finished."),
  t("pill.danger", "color", "A child agent that failed."),
  t("pill.option", "color", "A question option's fill on a pill card."),
  t("pill.option.hover", "color", "A question option's fill under the pointer."),
  t("pill.shadow", "shadow", "The pill's shadow."),
  t("pill.plume.tail", "color", "The working plume where it cools."),
  t("pill.plume.body", "color", "The working plume's body."),
  t("pill.plume.hot", "color", "The working plume at the nozzle."),
];

const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)*$/;

/** A catalog token's name. */
export function isTokenName(name: string): boolean {
  return name.length <= 128 && NAME.test(name);
}

/** The reserved group a plugin's own tokens live under (lane B). */
export const PLUGIN_TOKEN_GROUP = "plugin";

/** Any plugin's own token name: `plugin.<top-level id>.<name>`, the id with single hyphens. */
export const PLUGIN_TOKEN_NAME_RE = /^plugin\.[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*)+$/;

/** A plugin's own token name, for one plugin: `pluginTokenName("luna", "glow.soft")` → `plugin.luna.glow.soft`. */
export function pluginTokenName(pluginTopId: string, name: string): string {
  return `${PLUGIN_TOKEN_GROUP}.${pluginTopId}.${name}`;
}

/** Whether `name` is one of this plugin's own tokens (`plugin.<its top-level id>.…`). */
export function isPluginTokenName(name: string, pluginTopId: string): boolean {
  return name.length <= 128 && name.startsWith(`${PLUGIN_TOKEN_GROUP}.${pluginTopId}.`) && PLUGIN_TOKEN_NAME_RE.test(name);
}

/** The CSS custom property a token sets: `color.text.muted` → `--moss-color-text-muted`. Dots become
 *  hyphens; the hyphens a plugin id may hold become underscores, so the map is one to one. */
export function cssProperty(name: string): string {
  if (name.length > 128 || !(NAME.test(name) || PLUGIN_TOKEN_NAME_RE.test(name))) throw new Error(`not a token name: ${name}`);
  return `--moss-${name.replace(/-/g, "_").replace(/\./g, "-")}`;
}

/** `var(--moss-color-text-muted)`, for component styles. */
export function cssVar(name: string): string {
  return `var(${cssProperty(name)})`;
}

export const TOKEN_NAMES: ReadonlySet<string> = new Set(TOKENS.map((spec) => spec.name));

export function tokenSpec(name: string): TokenSpec | undefined {
  return TOKENS.find((spec) => spec.name === name);
}

/* ── The OS accent colour (lane B's pin, `tokens.ts`) ──────────────────────────────────────────────────────── */
//
// Controls follow the OS accent colour, as Claude's desktop app does. An accent token may be `"system"`: the core
// reads the OS accent (Electron's `systemPreferences.getAccentColor()` on macOS and Windows), and with no reading
// (Linux) the token keeps the value beneath it in the stack, the theme's accent. An ink on an accent may be
// `"auto"`: white when white reaches the ink's floor against the accent as painted, otherwise the theme's dark ink.
// The floor is 3:1 for glyph-only controls (WCAG 1.4.11) and 4.5:1 for controls with text labels.

/** The value an accent token takes to follow the OS accent colour. */
export const SYSTEM_ACCENT = "system";
/** The value an ink on an accent takes to be resolved by the core. */
export const AUTO_INK = "auto";

/** The tokens that may be `"system"` (lane B's `SYSTEM_ACCENT_TOKENS`): the accent, its fill, the focus ring, the approve
 *  button and the island's and the pill's ✓ circles. */
export const SYSTEM_ACCENT_TOKENS: readonly string[] = ["color.accent", "color.accent.fill", "color.focus", "card.approve.background", "island.accept", "pill.accept"];

/** Filled accent controls (lane B's `SYSTEM_LABEL_FILLS`): `"system"` there is the accent darkened in its own hue until
 *  white text reaches 4.5:1, so the label is always white, as the reference app draws it. `from` is the token whose
 *  resolved value it darkens (`color.accent.fill` follows `color.accent` as resolved, the theme's or the OS's); without
 *  it, the OS accent itself (`card.*` never derives from another token). `background` is what it sits on. */
export const LABEL_FILLS: Readonly<Record<string, { readonly background: string; readonly from?: string }>> = {
  "color.accent.fill": { background: "color.surface", from: "color.accent" },
  "card.approve.background": { background: "card.background" },
};
export const LABEL_FILL_TOKENS: readonly string[] = Object.keys(LABEL_FILLS);

/** The contrast white text needs on a filled button with a label. */
export const LABEL_FLOOR = 4.5;

/** What a label ink is where white falls short of 4.5:1, and a glyph ink where the theme's dark ink falls short of 3:1
 *  too (lane B's `LABEL_INK`). */
export const LABEL_INK = "#000000";

/** Lane B's catalog values for the accent tokens: what a `"system"` falls back to with nothing beneath it but the
 *  catalog (the base theme's own case) and no OS reading. */
export const CATALOG_ACCENTS: Readonly<Record<string, { readonly light: string; readonly dark: string }>> = {
  // The owner's plain neutral theme (no blue): black in light, near-white in dark, the same as MOSS's `--primary`.
  "color.accent": { light: "#0A0A0A", dark: "#F2F2F2" },
  "color.accent.fill": { light: "#0A0A0A", dark: "#F2F2F2" },
  "color.focus": { light: "#7A7A7A", dark: "#8C8C8C" },
  "card.approve.background": { light: "#0A0A0A", dark: "#F2F2F2" },
  "island.accept": { light: "#F2F2F2", dark: "#F2F2F2" },
  "pill.accept": { light: "#F2F2F2", dark: "#F2F2F2" },
};

export interface AutoInk {
  /** The accent it is drawn on. */
  readonly accent: string;
  /** What the control sits on, which an accent with alpha is flattened onto. */
  readonly background: string;
  /** A glyph ink's dark ink where white falls short, a token; a label ink takes `LABEL_INK`. */
  readonly darkInk?: string;
  /** 3 for glyph-only controls (WCAG 1.4.11), 4.5 for text labels. */
  readonly floor: 3 | 4.5;
}

/** The inks that may be `"auto"` (lane B's `AUTO_INKS`). A label ink reads at 4.5:1 on its fill; a glyph ink at 3:1 on
 *  the raw accent. */
export const AUTO_INKS: Readonly<Record<string, AutoInk>> = {
  "color.accent.contrast": { accent: "color.accent.fill", background: "color.surface", floor: 4.5 },
  "color.accent.glyph": { accent: "color.accent", background: "color.surface", floor: 3, darkInk: "color.accent.ink" },
  "card.approve.text": { accent: "card.approve.background", background: "card.background", floor: 4.5 },
  "island.accept.text": { accent: "island.accept", background: "island.surface", floor: 3, darkInk: "color.accent.ink" },
  "pill.accept.text": { accent: "pill.accept", background: "pill.surface", floor: 3, darkInk: "color.accent.ink" },
};
