// No blue (the owner's plain theme): the sealed pages are separate documents, so each sets its own neutral `accent-color` (the
// native checkbox) and its own `:focus-visible` rule, never the browser's blue ring.
import { describe, expect, test } from "bun:test";
import { buttonPage, fieldPage, ownCardPage } from "../src/main/sealed-pages";

const ruleBody = (text: string, selector: string): string | undefined => {
  const at = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const all = [...at.matchAll(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`, "gm"))].map((m) => m[1]);
  return all.length === 0 ? undefined : all.join("\n");
};
const styleOf = (html: string): string => [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");

const pages = {
  "a button's page": buttonPage({ cardId: "card_0a1b2c3d", token: "se_001abcdef", option: "allow_once", label: "Allow", kind: "approve" }),
  "a field's page": fieldPage({ cardId: "card_0a1b2c3d", token: "se_001abcdef", field: "title", value: { type: "text", text: "Run a command?" } }),
  "the card's own page": ownCardPage({ cardId: "c1", token: "t", origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Plugin Pack" } }, options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }], children: [{ id: "p/a", label: "A", checked: true }] }),
};

describe("MOSS Code's sealed pages draw no blue", () => {
  for (const [name, html] of Object.entries(pages)) {
    test(`${name} sets a neutral accent-color`, () => {
      expect(ruleBody(styleOf(html), ":root")).toMatch(/accent-color:\s*var\(--seal-text\)/);
    });
    test(`${name} has a :focus-visible rule in the seal's text colour`, () => {
      expect(ruleBody(styleOf(html), ":focus-visible")).toMatch(/outline:\s*2px solid var\(--seal-text\)/)
      // Two-tone, inside the frame: a surface-colour band beside the outline, so it shows on a button filled with the accent too.
      expect(ruleBody(styleOf(html), ":focus-visible")).toMatch(/box-shadow:\s*inset 0 0 0 4px var\(--seal-surface\)/);
      expect(styleOf(html)).not.toMatch(/focus-ring-color|outline:\s*auto/);
    });
  }
});
