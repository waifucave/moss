// The theme tokens the conversation wears, by lane B's catalog names (`packages/plugin-sdk/src/catalogs/tokens.ts`,
// B-M0 cc3aa7e76): `color.text.muted` arrives in CSS as `--moss-color-text-muted`. test/styles.test.ts
// fails if styles.css uses a token this list doesn't name, or this list names one styles.css doesn't use.
// The shell's gallery test checks every catalog name here against a snapshot of B's catalog.

/** Tokens from lane B's catalog. */
export const CATALOG_TOKENS = [
  "bubble.radius",
  "bubble.user.background",
  "color.accent",
  "color.accent.contrast",
  "color.accent.fill",
  "color.accent.text",
  "color.attention",
  "color.attention.text",
  "color.control",
  "color.danger",
  "color.diff.added",
  "color.diff.removed",
  "color.hairline",
  "color.hairline.raised",
  "color.hover",
  "color.raised",
  "color.selected",
  "color.success",
  "color.surface",
  "color.text",
  "color.text.muted",
  "color.text.placeholder",
  "color.text.secondary",
  "composer.background",
  "composer.placeholder",
  "font.display",
  "font.line.body",
  "font.line.tight",
  "font.mono",
  "font.sans",
  "font.size.body",
  "font.size.caption",
  "font.size.code",
  "font.size.control",
  "font.size.label",
  "font.size.title",
  "font.weight.medium",
  "font.weight.regular",
  "font.weight.semibold",
  "line.width",
  "radius.large",
  "radius.medium",
  "radius.round",
  "radius.small",
  "space.l",
  "space.m",
  "space.s",
  "space.xl",
  "space.xs",
] as const;

/** The `moss` plugin's own tokens (`plugin.moss.<name>`, B's rule for a plugin's own), each a request to
 *  B for a catalog entry (listed in the PR body). */
export const PART_TOKENS: readonly string[] = [
  "plugin.moss.code.call",
  "plugin.moss.code.keyword",
  "plugin.moss.code.number",
  "plugin.moss.code.string",
  "plugin.moss.code.type",
  "plugin.moss.line.code",
  "plugin.moss.mark",
  "plugin.moss.size.meta",
];

export const TOKENS: readonly string[] = [...CATALOG_TOKENS, ...PART_TOKENS];

/** `color.text.muted` → `--moss-color-text-muted` (B's `cssProperty`). */
export const cssVariable = (token: string) => `--moss-${token.replace(/-/g, "_").replace(/\./g, "-")}`;
