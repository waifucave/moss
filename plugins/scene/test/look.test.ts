// The panel's look: every theme property the plugin names is a token of the SDK's catalogue (a name the theme doesn't set falls back to
// its light value in dark mode), and the Pose mode's handles are neutral: no blue, never the accent.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Color } from "three";
import { TOKEN_NAMES } from "@waifucave/moss-plugin-sdk";
import { HANDLE_COLORS } from "../client/pose/handles";

const root = join(import.meta.dir, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(css|tsx?)$/.test(f) ? [p] : []; });

describe("the look", () => {
  test("every var(--moss-…) in the plugin is a token of the SDK's catalogue", () => {
    const known = new Set([...TOKEN_NAMES].map((name) => `--moss-${name.replaceAll(".", "-")}`));
    const named = new Set<string>();
    for (const file of [...files(join(root, "client")), ...files(join(root, "shared"))]) {
      for (const [, prop] of readFileSync(file, "utf8").matchAll(/var\(\s*(--moss-[a-z0-9-]+)/g)) named.add(prop!);
    }
    expect(named.size).toBeGreaterThan(5);
    expect([...named].filter((p) => !known.has(p))).toEqual([]);
    expect([...named].some((p) => /accent/.test(p))).toBe(false);
  });

  test("the pose handles are grey: no colour of their own", () => {
    expect(Object.keys(HANDLE_COLORS).length).toBeGreaterThan(0);
    for (const [what, hex] of Object.entries(HANDLE_COLORS)) {
      const hsl = new Color(hex).getHSL({ h: 0, s: 0, l: 0 });
      expect(hsl.s, what).toBeLessThan(0.08);
    }
  });
});
