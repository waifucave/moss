// MOSS's look for a Craft editor (vendor/craft/README.md, "Route A"): the layer's live tokens (the theme's flat dotted
// names, `color.*`, `radius.*`, …, as the `tokens` layer message carries them) turned into a `craft-design-theme` v1
// file, which the editor's `theme` host message takes and draws over its own palette, live.
//
// Shared by the Office and Creative pages at bundle time. This stays private to the built-in editors.
//
// Only names the token catalogue has are read (docs/brand.md, rule 11: the live tokens, never copied values). The
// appearance is the `appearance` token every layer's tokens carry. A pin is written only for a colour that parses; craft-theme refuses a
// translucent `surface.*`, so surfaces are made opaque. Nothing blue is sent: no MOSS token is blue, and the status `info`
// seed, which craft-theme requires, is MOSS's muted grey.
type TokenValue = string | number;

export type Appearance = "light" | "dark";
type Tokens = Readonly<Record<string, TokenValue>>;

export interface CraftThemeFile {
  schema: "craft-design-theme";
  schema_version: 1;
  id: string;
  name: string;
  version: 1;
  variants: "both";
  seeds: { neutral: string; accent: string; status: { good: string; warn: string; bad: string; info: string } };
  shape: { radius: { control: number; surface: number; window: number; panel: number; button: number } } | null;
  light: Record<string, string>;
  dark: Record<string, string>;
}

/** The theme for the editor and the appearance it is drawn in. */
export interface EditorTheme {
  theme: CraftThemeFile;
  appearance: Appearance;
}

/** `#rgb`, `#rrggbb` or `#rrggbbaa`, as `#RRGGBB[AA]` (AA dropped when opaque); undefined for anything else. */
export function hexColor(v: TokenValue | undefined): string | undefined {
  if (typeof v !== "string") return undefined;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
  if (m === null) return undefined;
  let h = m[1]!.toUpperCase();
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length === 8 && h.endsWith("FF")) h = h.slice(0, 6);
  return `#${h}`;
}

/** The colour without its alpha (a surface must be opaque). */
const opaque = (hex: string | undefined): string | undefined => hex?.slice(0, 7);

/** Whether a colour reads as blue: a hue between cyan and violet with some saturation (HSV). */
export function isBlue(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (max === 0 || d / max < 0.15 || d < 0.06) return false;
  const hue = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  const h = (hue + 360) % 360;
  return h >= 185 && h <= 265;
}

/** The appearance the tokens are for: their `appearance` token ("light" when a layer sends none). */
export function appearanceOf(tokens: Tokens): Appearance {
  return tokens["appearance"] === "dark" ? "dark" : "light";
}

const px = (v: TokenValue | undefined, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.min(32, Math.round(n)) : fallback;
};

/** craft-theme's colour tokens, each from the MOSS token that means the same; `surface` ones made opaque. */
const PINS: readonly (readonly [craft: string, moss: string, older?: string])[] = [
  ["surface.background", "color.canvas"],
  ["surface.panel", "color.surface"],
  ["surface.raised", "color.float"],
  ["surface.chrome", "color.raised"],
  ["surface.control", "color.control"],
  ["surface.sunken", "color.canvas"],
  ["text.on_inverse", "color.text"],
  ["line.border", "color.hairline"],
  ["line.divider", "color.hairline"],
  ["line.control_edge", "color.hairline.raised"],
  ["line.focus", "focus.ring.color", "color.focus"],
  ["text.normal", "color.text"],
  ["text.muted", "color.text.muted"],
  ["text.disabled", "color.text.placeholder"],
  ["text.on_accent", "color.accent.contrast"],
  ["accent.solid", "color.accent.fill"],
  ["accent.pressed", "color.text.secondary"],
  ["accent.soft", "color.accent.soft"],
  ["accent.border", "color.accent"],
  ["state.hover", "state.hover.background", "color.hover"],
  ["state.pressed", "state.pressed.background", "color.selected"],
  ["state.selected", "state.selected.background", "color.selected"],
  ["status.bad.fg", "color.danger"],
  ["status.warn.bg", "color.raised"],
  ["status.warn.border", "color.attention"],
  ["status.info.bg", "color.raised"],
  ["status.info.border", "color.hairline.raised"],
];

/** The pins of one appearance from its tokens. `controlPin` names the craft token for control surfaces at the editor's
 *  craft-libs rev (newer craft-theme dropped `surface.control`); null leaves the pin out, and the editor's own theme
 *  resolves that surface from its seeds. */
function pinsOf(tokens: Tokens, controlPin: string | null = "surface.control"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [craft0, moss, older] of PINS) {
    const craft = craft0 === "surface.control" ? controlPin : craft0;
    if (craft === null) continue;
    const v = hexColor(tokens[moss]) ?? (older !== undefined ? hexColor(tokens[older]) : undefined);
    const hex = craft.startsWith("surface.") ? opaque(v) : v;
    if (hex !== undefined) out[craft] = hex;
  }
  // What the editor says for a moment lies on a card like the bar and the others (moss_quiet.rs, `Palette::of`), not on the opposite of the panel.
  const card = opaque(hexColor(tokens[appearanceOf(tokens) === "dark" ? "color.raised" : "color.surface"]));
  if (card !== undefined) out["surface.inverse"] = card;
  return out;
}

/** The theme file for the editor from the layer's tokens. The layer has one appearance's tokens; the other appearance's
 *  map holds only what the editor draws on white paper (a page's selection and focus), in a dark ink that reads
 *  there, so a page in dark mode never shows the upstream's own colours. */
export function editorTheme(tokens: Tokens, o: { controlPin?: string | null } = {}): EditorTheme {
  const appearance = appearanceOf(tokens);
  const own = pinsOf(tokens, o.controlPin === undefined ? "surface.control" : o.controlPin);
  const grey = hexColor(tokens["color.text.muted"]) ?? "#6B6B6B";
  const seed = (name: string, fallback: string) => opaque(hexColor(tokens[name])) ?? fallback;
  const sheetInk = opaque(hexColor(tokens["color.text.inverse"])) ?? "#1F1F1F";
  const sheet: Record<string, string> = { "accent.solid": sheetInk, "accent.soft": `${sheetInk}1F`, "line.focus": sheetInk };
  const theme: CraftThemeFile = {
    schema: "craft-design-theme",
    schema_version: 1,
    id: "moss.host",
    name: "MOSS",
    version: 1,
    variants: "both",
    seeds: {
      neutral: opaque(grey)!,
      accent: seed("color.accent.fill", opaque(grey)!),
      status: { good: seed("color.success", "#1E7F47"), warn: seed("color.attention", "#C27C00"), bad: seed("color.danger", "#C93C3C"), info: opaque(grey)! },
    },
    shape: {
      radius: {
        control: px(tokens["control.input.radius"] ?? tokens["radius.medium"], 8),
        surface: px(tokens["radius.medium"], 8),
        window: px(tokens["radius.large"], 12),
        panel: px(tokens["radius.medium"], 8),
        button: px(tokens["control.button.radius"] ?? tokens["radius.medium"], 8),
      },
    },
    light: appearance === "light" ? own : sheet,
    dark: appearance === "dark" ? own : {},
  };
  return { theme, appearance };
}

/** Every colour the file sends, with where it is (`light."accent.solid"`, `seeds.accent`). */
export function colorsOf(theme: CraftThemeFile): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(theme.light)) out.push([`light."${k}"`, v]);
  for (const [k, v] of Object.entries(theme.dark)) out.push([`dark."${k}"`, v]);
  out.push(["seeds.neutral", theme.seeds.neutral], ["seeds.accent", theme.seeds.accent]);
  for (const [k, v] of Object.entries(theme.seeds.status)) out.push([`seeds.status.${k}`, v]);
  return out;
}

/** The appearance marker records delivery only. The picture job separately measures the drawn pixels. */
export function sendTheme(canvas: HTMLCanvasElement, id: string, value: EditorTheme): void {
  canvas.dispatchEvent(new CustomEvent(`${id}:theme`, { detail: { theme: JSON.stringify(value.theme), appearance: value.appearance } }));
  canvas.setAttribute("data-moss-appearance", value.appearance);
}

export function commandKey(nav: { platform?: string; userAgentData?: { platform?: string } } = navigator): "Cmd" | "Ctrl" {
  return /^mac/i.test(nav.userAgentData?.platform || nav.platform || "") ? "Cmd" : "Ctrl";
}

/** A shortcut with the system's own command key as a menu writes it: `⇧⌘Z` on a Mac, `Ctrl+Shift+Z` elsewhere. */
export function shortcut(key: string, shift = false, nav?: Parameters<typeof commandKey>[0]): string {
  return commandKey(nav) === "Cmd" ? `${shift ? "⇧" : ""}⌘${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
}
