// No blue (the owner's plain theme): the native controls (radio, checkbox, range, select) and the keyboard focus ring are drawn in
// the window's neutral colours, never the system's blue. Each document sets one `accent-color` and one `:focus-visible` rule.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buttonPage, ownCardPage } from "../src/main/sealed-pages";

const css = readFileSync(join(import.meta.dir, "..", "src", "window", "window.css"), "utf8");

/** The bodies of every rule whose selector is exactly `selector`, joined. */
const ruleBody = (text: string, selector: string): string | undefined => {
  const at = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const all = [...at.matchAll(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`, "gm"))].map((m) => m[1]);
  return all.length === 0 ? undefined : all.join("\n");
};
const styleOf = (html: string): string => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");

describe("the MOSS window draws no blue", () => {
  test("the window sets a neutral accent-color for its native controls", () => {
    expect(ruleBody(css, ":root")).toMatch(/accent-color:\s*var\(--primary\)/);
    expect(css).toMatch(/--primary:\s*#0A0A0A/);
    expect(css).toMatch(/--primary:\s*#F2F2F2/);
  });

  test("the window has one :focus-visible rule in the neutral colour, never the browser's blue ring", () => {
    const body = ruleBody(css, ":focus-visible");
    expect(body).toMatch(/outline:\s*1\.5px solid var\(--focus-ring\)/);
    expect(css).not.toMatch(/focus-ring-color|outline:\s*auto/);
  });

  test("a text field draws no outline: its caret shows", () => {
    expect(css).toMatch(/:where\(textarea, \[contenteditable\][^\n]*\):focus-visible \{ outline: none; \}/);
  });
});

describe("MOSS's sealed pages draw no blue", () => {
  const pages = {
    "a button's page": buttonPage({ cardId: "card_0a1b2c3d", token: "se_001abcdef", option: "allow_once", label: "Allow", kind: "approve" }),
    "the card's own page": ownCardPage({ cardId: "c1", token: "t", origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Plugin Pack" } }, options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }], children: [{ id: "p/a", label: "A", checked: true }] }),
  };
  for (const [name, html] of Object.entries(pages)) {
    test(`${name} sets a neutral accent-color`, () => {
      expect(ruleBody(styleOf(html), ":root")).toMatch(/accent-color:\s*var\(--seal-text\)/);
    });
    test(`${name} has a :focus-visible rule in the seal's text colour`, () => {
      expect(ruleBody(styleOf(html), ":focus-visible")).toMatch(/outline:\s*2px solid var\(--seal-text\)/)
      // Two-tone, inside the frame: a surface-colour band beside the outline, so it shows on a button filled with the accent too.
      expect(ruleBody(styleOf(html), ":focus-visible")).toMatch(/box-shadow:\s*inset 0 0 0 4px var\(--seal-surface\)/);
    });
  }
});
