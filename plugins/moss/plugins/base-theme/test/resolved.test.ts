// `tokens.resolved.json` is generated from theme.json (scripts/resolve.ts) for the Craft editors' builds. These rows keep it current and plain.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { TOKENS } from "@waifucave/moss-plugin-sdk";
import { RESOLVED_FILE, THEME_FILE, resolvedText, type Resolved } from "../scripts/resolve";

const onDisk = readFileSync(RESOLVED_FILE, "utf8");
const resolved = JSON.parse(onDisk) as Resolved;
const theme = JSON.parse(readFileSync(THEME_FILE, "utf8")) as { tokens: Record<string, string | number>; dark: { tokens: Record<string, string | number> } };

describe("tokens.resolved.json", () => {
  test("regenerating from theme.json gives the same bytes (run `bun scripts/resolve.ts` after editing theme.json)", () => {
    expect(resolvedText(readFileSync(THEME_FILE, "utf8"))).toBe(onDisk);
  });

  test("is version 1 with a light and a dark map, each holding every catalog token", () => {
    expect(resolved.version).toBe(1);
    for (const appearance of ["light", "dark"] as const) {
      for (const { name } of TOKENS) expect(resolved[appearance][name], `${name} (${appearance})`).toBeDefined();
    }
  });

  test("keeps theme.json's own names and values, dark where the theme overrides them", () => {
    for (const [name, value] of Object.entries(theme.tokens)) expect(resolved.light[name], name).toBe(value);
    for (const [name, value] of Object.entries({ ...theme.tokens, ...theme.dark.tokens })) expect(resolved.dark[name], name).toBe(value);
  });

  test("every value is plain: no system or auto word, no var(), no other token's name", () => {
    for (const appearance of ["light", "dark"] as const) {
      for (const [name, value] of Object.entries(resolved[appearance])) {
        expect(value, name).not.toBe("system");
        expect(value, name).not.toBe("auto");
        expect(typeof value === "number" || (typeof value === "string" && value.trim() !== "" && !/var\(|\{|--moss-/.test(value)), name).toBe(true);
      }
    }
  });

  test("tells each appearance its own name", () => {
    expect([resolved.light.appearance, resolved.dark.appearance]).toEqual(["light", "dark"]);
  });
});
