// How code looks in MOSS Code (its conversations, changes, files and terminal): the colours of its words, and its font. The
// person's pick is kept in `ui.settings`; the app lays it over the theme.
/** Colours as light and dark, each legible on the theme's own code block (4.5:1). */
export interface CodeTheme { title: string; colours?: Readonly<Record<"keyword" | "string" | "number" | "call" | "type", readonly [light: string, dark: string]>> }

export const CODE_THEME_IDS = ["theme", "warm", "cool", "strong", "plain"] as const;
export type CodeThemeId = (typeof CODE_THEME_IDS)[number];

export const CODE_THEMES: Readonly<Record<CodeThemeId, CodeTheme>> = {
  theme: { title: "The theme's" },
  warm: { title: "Warm", colours: { keyword: ["#A03A2E", "#F0957F"], string: ["#6E5B00", "#E2C46B"], number: ["#8A3F74", "#E0A0CC"], call: ["#8A4B12", "#F0B06E"], type: ["#5B6416", "#C3CC7A"] } },
  cool: { title: "Cool", colours: { keyword: ["#3A55B8", "#93AEFF"], string: ["#0A6A5C", "#7FD6C4"], number: ["#7044A8", "#C6A6F5"], call: ["#1F6391", "#86C8F2"], type: ["#4A5A86", "#B0BEE6"] } },
  strong: { title: "Strong", colours: { keyword: ["#B0007A", "#FF7AC6"], string: ["#0A6B1F", "#7EE787"], number: ["#0550C8", "#79C0FF"], call: ["#6A32C9", "#D2A8FF"], type: ["#9A4600", "#FFB870"] } },
  plain: { title: "No colours" },
};

/** A font's name as the person types it; empty: the app's own. */
export const CODE_FONT = /^(?:[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59})?$/u;
const OWN_FONTS = `ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace`;

/** The theme tokens the pick sets in one appearance; none for the theme's own look. `text`: the colour of a word without one. */
export function codeLookTokens(o: { codeTheme?: string | undefined; codeFont?: string | undefined }, dark: boolean, text: () => string): Record<string, string> {
  const out: Record<string, string> = {};
  const theme = CODE_THEME_IDS.find((id) => id === o.codeTheme);
  if (theme !== undefined && theme !== "theme") {
    for (const part of ["keyword", "string", "number", "call", "type"] as const) out[`plugin.moss.code.${part}`] = CODE_THEMES[theme].colours?.[part][dark ? 1 : 0] ?? text();
  }
  if (o.codeFont && CODE_FONT.test(o.codeFont)) out["font.mono"] = `"${o.codeFont}", ${OWN_FONTS}`;
  return out;
}
