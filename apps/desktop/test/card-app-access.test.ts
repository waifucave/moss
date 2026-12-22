// A card that asks whether an app may be used, in both apps' main processes: the small page each draws, the one frame MOSS Code's parts
// place, and when the app counts the card as in place (its other answers are behind "More options").
import { describe, expect, test } from "bun:test";
import { accessCardOf } from "@waifucave/moss-protocol";
import * as codePages from "../src/main/sealed-pages";
import { SealedFrames as CodeFrames } from "../src/main/sealed";
import * as mossPages from "../../moss/src/main/sealed-pages";
import { SealedFrames as MossFrames } from "../../moss/src/main/sealed";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CARD = {
  id: "card_app", kind: "tool", access: "app" as const, accessRow: "opensky:com.apple.TextEdit", computer: "Studio", session: "s_alpha", bot: "alpha", origin: "bot", issuedAt: 0, expiresAt: null, hash: "h",
  say: { ask: "Allow Alpha to use TextEdit?", labels: {}, always: "Always allow counts for all bots and agents.", said: [] },
  fields: { title: { type: "text", text: "Allow Alpha to use TextEdit?" }, computer: { type: "text", text: "Studio" }, reason: { type: "text", text: "This app can run commands." } },
  options: [
    { id: "always", kind: "approve" as const, label: "Always allow" }, { id: "session", kind: "approve" as const, label: "Allow until MOSS restarts", more: true as const },
    { id: "once", kind: "approve" as const, label: "Allow once", more: true as const }, { id: "refuse", kind: "deny" as const, label: "Refuse", more: true as const },
  ],
};
const pages = { "MOSS Code": codePages, MOSS: mossPages as unknown as typeof codePages };
const frames = { "MOSS Code": CodeFrames, MOSS: MossFrames as unknown as typeof CodeFrames };
const parent = { parent: { processId: 1, routingId: 1 } };

for (const [app, p] of Object.entries(pages)) {
  const own = (over: Record<string, unknown> = {}) => p.ownCardPage({ cardId: CARD.id, token: "t".repeat(43), origin: "bot", issuedAt: 0, expiresAt: null, fields: CARD.fields, options: CARD.options, computer: "Studio", access: accessCardOf(CARD)!, ...over } as never);
  describe(`${app}'s own page of the card`, () => {
    test("the icon, the question, the note, Always allow; the other three behind More options, shut", () => {
      const html = own({ icon: PNG });
      expect(html).toContain(`data:image/png;base64,${PNG}`);
      expect(html).toContain("Allow Alpha to use TextEdit?");
      expect(html).toContain("This app can run commands.");
      expect(html).toContain("Always allow counts for all bots and agents.");
      const body = html.slice(html.indexOf("<main"));
      expect(body).toMatch(/<details class="access-more"><summary>More options<\/summary>/);
      const behind = body.slice(body.indexOf("<details"), body.indexOf("</details>"));
      const ids = (h: string) => [...h.matchAll(/data-option="([^"]+)"/g)].map((m) => m[1]);
      expect(ids(behind)).toEqual(["session", "once", "refuse"]);
      expect(ids(body.replace(behind, ""))).toEqual(["always"]);
      expect(body).not.toContain("Show everything this approves");
    });

    test("without an icon it shows the app's letter, and any other card keeps its page", () => {
      expect(own()).toContain('access-tile" aria-hidden="true">T</span>');
      expect(own({ access: undefined })).not.toContain("access-more\">");
    });
  });

  describe(`${app}: the card is in place`, () => {
    test("when Always allow shows, in the window asked about; a card with nothing behind More options still needs both", () => {
      const store = new frames[app as keyof typeof frames]();
      store.fromCore(CARD);
      const always = store.mint(CARD.id, "button:always", parent, 7)!;
      expect(store.buttonsVisible(CARD.id)).toBe(false);
      store.markVisible(always.token, true);
      expect(store.buttonsVisible(CARD.id)).toBe(true);
      expect(store.buttonsVisible(CARD.id, 7)).toBe(true);
      expect(store.buttonsVisible(CARD.id, 8)).toBe(false);
      const plain = { ...CARD, id: "card_plain", access: undefined, options: CARD.options.map(({ id, kind, label }) => ({ id, kind, label })) };
      store.fromCore(plain);
      store.markVisible(store.mint(plain.id, "button:always", parent, 7)!.token, true);
      expect(store.buttonsVisible(plain.id)).toBe(false);
      store.markVisible(store.mint(plain.id, "button:refuse", parent, 7)!.token, true);
      expect(store.buttonsVisible(plain.id)).toBe(true);
    });

    test("the card keeps what it is and its settings row", () => {
      const store = new frames[app as keyof typeof frames]();
      store.fromCore(CARD);
      const made = store.mint(CARD.id, "own", parent)!;
      expect(store.serve(made.token)!.card).toMatchObject({ access: "app", accessRow: "opensky:com.apple.TextEdit" });
    });
  });
}

test("the one frame a part places in MOSS Code: the icon, the question and the note, no answer in it", () => {
  const html = codePages.accessFieldPage({ cardId: CARD.id, token: "t".repeat(43), access: accessCardOf(CARD)!, icon: PNG });
  expect(html).toContain('class="access"');
  expect(html).toContain("This app can run commands.");
  expect(html).toContain("Always allow counts for all bots and agents.");
  expect(html).not.toContain('class="seal-button"');
});
