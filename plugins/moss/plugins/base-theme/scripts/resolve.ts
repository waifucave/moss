// Writes `tokens.resolved.json` beside theme.json: every token the base theme gives a page, in light and dark, as plain values
// (no `system`, no `auto`, nothing that names another token). It is `resolveTokens` itself (the SDK's), run over theme.json, so
// the values are the ones a page gets; the Craft editors read this file instead of resolving a theme themselves.
//
//   bun scripts/resolve.ts          rewrite tokens.resolved.json
//
// A test (test/resolved.test.ts) regenerates it in memory and fails when the checked-in file differs.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveTokens, type TokenValue } from "@waifucave/moss-plugin-sdk";

export const THEME_FILE = join(import.meta.dir, "..", "theme.json");
export const RESOLVED_FILE = join(import.meta.dir, "..", "tokens.resolved.json");

export interface Resolved {
  version: 1;
  light: Record<string, TokenValue>;
  dark: Record<string, TokenValue>;
}

/** The resolved file's text for a theme file's text: stable key order (the catalog's, then the theme's own), two-space indent, final newline. */
export function resolvedText(themeText: string): string {
  const theme = JSON.parse(themeText) as { appearance?: "light" | "dark" | "both"; tokens: Record<string, TokenValue>; dark?: { tokens: Record<string, TokenValue> } };
  const layer = { appearance: theme.appearance ?? "both", tokens: theme.tokens, ...(theme.dark !== undefined ? { dark: theme.dark } : {}) } as const;
  const out: Resolved = { version: 1, light: resolveTokens("light", [layer]), dark: resolveTokens("dark", [layer]) };
  return `${JSON.stringify(out, null, 2)}\n`;
}

if (import.meta.main) {
  writeFileSync(RESOLVED_FILE, resolvedText(readFileSync(THEME_FILE, "utf8")));
  console.log(`wrote ${RESOLVED_FILE}`);
}
