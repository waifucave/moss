// A card with two plain approves (the Accept-edits folder offer: "Just this change" and "Let its file tools change files in …"): the order
// is ONE rule (protocol `orderCardOptions`), and the island, the pill and both apps' card pages draw it. This reads the rule, the order and
// the looks; it does no layout (happy-dom and a page string have none): the widths are measured in a real Electron by sealed-layout.test.ts.
import { describe, expect, test } from "bun:test";
import { isSecondaryApprove, orderCardOptions } from "@waifucave/moss-protocol";
import * as codePages from "../src/main/sealed-pages";
import * as mossPages from "../../moss/src/main/sealed-pages";
import { sealedButtons as islandButtons } from "../../../plugins/moss/plugins/island/src/model/cards";
import { sealedButtons as pillButtons } from "../../../plugins/moss/plugins/pill/src/model/cards";

const FOLDER = "Let its file tools change files in …/work/proj";
const options = [
  { id: "once", kind: "approve" as const, label: "Just this change" },
  { id: "folder", kind: "approve" as const, label: FOLDER },
  { id: "deny", kind: "deny" as const, label: "Deny" },
];
const withAlways = [options[0]!, { id: "always", kind: "approve" as const, label: "Always allow", remember: "always" as const }, options[1]!, options[2]!];
const TOKEN = "t".repeat(43);

/** The option ids of a card page's buttons, in the order they are drawn. */
function drawn(html: string): string[] {
  return [...html.matchAll(/<button type="button" class="seal-button"[^>]*?data-option="([^"]+)"/g)].map((m) => m[1]!);
}

const pages = { "MOSS Code": codePages, MOSS: mossPages as unknown as typeof codePages };

describe("two plain approves: one order, on every surface", () => {
  for (const [set, name] of [[options, "folder offer"], [withAlways, "folder offer with an always"]] as const) {
    const want = orderCardOptions(set.map(({ id, kind, ...rest }) => ({ id, kind, ...("remember" in rest ? { remember: rest.remember } : {}) }))).map((o) => o.id);
    test(`${name}: the narrow answer last, the ✕ just before it, the wider grant never the last`, () => {
      expect(want.at(-1)).toBe("once");
      expect(want.at(-2)).toBe("deny");
      expect(want).toContain("folder");
    });
    test(`${name}: the island and the pill draw the protocol's order`, () => {
      const meta = set.map(({ id, kind, ...rest }) => ({ id, kind, ...("remember" in rest ? { remember: rest.remember } : {}) }));
      expect(islandButtons({ kind: "approval", options: meta }).map((b) => b.option)).toEqual(want);
      expect(pillButtons({ kind: "approval", options: meta }).map((b) => b.option)).toEqual(want);
    });
    for (const [app, p] of Object.entries(pages)) {
      test(`${name}: ${app}'s card page draws the protocol's order, each button bound to its own option`, () => {
        const html = p.ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Edit a file?" } }, options: set });
        expect(drawn(html)).toEqual(want);
        expect(new Set(drawn(html)).size).toBe(want.length);
      });
    }
  }

  test("no two buttons look the same: every approve is a label, the wider ones are quiet, the primary is not", () => {
    const meta = options.map(({ id, kind }) => ({ id, kind }));
    for (const plan of [islandButtons({ kind: "approval", options: meta }), pillButtons({ kind: "approval", options: meta })]) {
      expect(plan.map((b) => [b.option, b.look])).toEqual([["folder", "label"], ["deny", "cross"], ["once", "label"]]);
    }
    expect(options.map((o) => isSecondaryApprove(options, o.id))).toEqual([false, true, false]);
    for (const [app, p] of Object.entries(pages)) {
      const page = (o: (typeof options)[number]) => p.buttonPage({ cardId: "card_x", token: TOKEN, option: o.id, label: o.label, kind: o.kind, look: "label", ...(isSecondaryApprove(options, o.id) ? { secondary: true } : {}) });
      const once = page(options[0]!);
      const folder = page(options[1]!);
      expect(once, app).toContain('class="seal-button"');
      expect(folder, app).toContain('class="seal-button quiet"');
      expect(once, app).toContain(`data-option="once"`);
      expect(folder, app).toContain(`data-option="folder"`);
      expect(once).not.toEqual(folder);
    }
  });

  test("the card's own page draws the wider approve quiet, and only when there are several", () => {
    for (const [app, p] of Object.entries(pages)) {
      const html = p.ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Edit?" } }, options });
      expect(html, app).toMatch(/data-secondary="yes" data-option="folder"/);
      expect(html, app).not.toMatch(/data-secondary="yes" data-option="once"/);
      const one = p.ownCardPage({ cardId: "card_x", token: TOKEN, origin: "user", issuedAt: 0, expiresAt: null, fields: { title: { type: "text", text: "Edit?" } }, options: [options[0]!, options[2]!] });
      expect(one, app).not.toMatch(/<button[^>]*data-secondary/);
    }
  });

  test("the button cap is a px measure of 120 to 1200, so no token hides a label", () => {
    for (const [app, p] of Object.entries(pages)) {
      const page = (v: string) => p.buttonPage({ cardId: "card_x", token: TOKEN, option: "o", label: FOLDER, kind: "approve", look: "label", tokens: { "card.button.maxwidth": v } });
      expect(page("368px"), app).toContain("--moss-card-button-maxwidth: 368px");
      for (const bad of ["20px", "119px", "1201px", "50%", "30em", "calc(1px)"]) expect(page(bad), `${app} ${bad}`).not.toContain("--moss-card-button-maxwidth:");
    }
  });
});
