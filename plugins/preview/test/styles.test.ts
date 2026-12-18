// The look: only tokens from the SDK's catalogue, no colour written out, nothing blue, and every token the sheet uses is the one tokens.ts lists.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOKEN_NAMES, TOKENS as CATALOGUE } from "@waifucave/moss-plugin-sdk";
import { cssVariable, TOKENS } from "../client/tokens";

const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|\b(?:white|black|red|green|blue|gray|grey|silver|yellow|orange|purple|pink|cyan|teal|indigo|violet)\b/;

describe("the preview's stylesheet", () => {
  test("it has rules", () => {
    expect(css.trim().length).toBeGreaterThan(200);
  });

  test("every token it lists is in the SDK's catalogue, and the sheet uses exactly the ones listed", () => {
    expect(TOKENS.filter((t) => !TOKEN_NAMES.has(t))).toEqual([]);
    const used = new Set([...css.matchAll(/var\((--moss-[a-z0-9_-]+)/g)].map((m) => m[1]));
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...used].filter((v) => !listed.has(v!))).toEqual([]);
    expect([...listed].filter((v) => !used.has(v))).toEqual([]);
  });

  test("each token carries its catalogue light value as the fallback (the focus ring's is the text colour: no blue is written in)", () => {
    const fallbacks = [...css.matchAll(/var\((--moss-[a-z0-9_-]+), ([^;]*?)\)(?=[;\s,)])/g)].map((m) => [m[1]!, m[2]!] as const);
    expect(fallbacks.length).toBeGreaterThan(20);
    for (const [variable, value] of fallbacks) {
      const token = CATALOGUE.find((t) => cssVariable(t.name) === variable);
      expect(token, variable).toBeDefined();
      expect(value, variable).toBe(variable === "--moss-color-focus" ? "currentColor" : String(token!.default));
    }
    expect(css.match(/var\(--moss-[a-z0-9_-]+\)/g)).toBeNull();
  });

  test("it writes no colour out but those fallbacks: every colour is a token, so it is plain and neutral, with no blue", () => {
    const bare = css.replace(/var\((--moss-[a-z0-9_-]+), [^;]*?\)(?=[;\s,)])/g, "var($1)");
    expect(bare.split("\n").filter((l) => COLOR_LITERAL.test(l))).toEqual([]);
    for (const t of TOKENS) expect(t).not.toMatch(/accent|blue/);
  });
});
