// The theme tokens the preview wears, by the SDK's catalogue names (`TOKEN_NAMES`): `color.text.muted` arrives in CSS as `--moss-color-text-muted`.
// test/styles.test.ts fails if styles.css uses a token this list doesn't name, or this list names one the catalogue doesn't have.
export const TOKENS: readonly string[] = [
  "color.danger",
  "color.focus",
  "color.hairline",
  "color.hairline.raised",
  "color.hover",
  "color.raised",
  "color.surface",
  "color.text",
  "color.text.muted",
  "color.text.secondary",
  "font.sans",
  "font.size.body",
  "font.size.control",
  "font.size.label",
  "radius.medium",
  "radius.small",
  "space.m",
  "space.s",
  "space.xl",
  "space.xs",
];

/** `color.text.muted` → `--moss-color-text-muted`. */
export const cssVariable = (token: string) => `--moss-${token.replace(/-/g, "_").replace(/\./g, "-")}`;
