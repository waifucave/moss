// A card that asks whether an app may be used, in both apps' main processes: the small page each draws, the one frame MOSS Code's parts
// place, and when the app counts the card as in place (its other answers are behind "More options").
import { describe, expect, test } from "bun:test";
import { accessCardOf, shortAccessCardOf, UNLOCK_OWN_CARD_ONLY, UnlockEntries, unlockGivenOf } from "@waifucave/moss-protocol";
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

/** The card that asks to unlock a locked Mac (engine: approvals/unlock-card.ts), as the engine sends it. */
const UNLOCK = {
  ...CARD, id: "card_unlock", access: "foreground" as const, accessRow: "opensky:unlock-screen",
  say: { ask: "Unlock Delta?", labels: {}, said: ["title", "computer"], title: "Unlock Delta?", line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.", acts: ["reason"] },
  fields: { title: { type: "text", text: "Unlock Delta?" }, computer: { type: "text", text: "Studio" } },
  options: [{ id: "unlock", kind: "approve" as const, label: "Unlock" }, { id: "no", kind: "deny" as const, label: "Not now" }],
};
const entries = (field: boolean) => new UnlockEntries(async () => ({ computer: "Delta", field, ask: "0".repeat(24), key: "k".repeat(43) }));

for (const [app, p] of Object.entries(pages)) {
  const own = (unlock?: string, over: Record<string, unknown> = {}) => p.ownCardPage({ cardId: UNLOCK.id, token: "t".repeat(43), origin: "bot", issuedAt: 0, expiresAt: null, fields: UNLOCK.fields, options: UNLOCK.options, computer: "Studio", access: shortAccessCardOf({ ...UNLOCK, ...over })!, ...(unlock === undefined ? {} : { unlock }) } as never);
  describe(`${app}: the card that asks to unlock a screen`, () => {
    test("the question, who needs it, the password's field with its switch on, Unlock and Not now", () => {
      const html = own("Delta"), body = html.slice(html.indexOf("<main"));
      expect(body).toContain("Unlock Delta?");
      expect(body).toContain("MOSS types your password and locks Delta again when Alpha is done.");
      expect(body).toMatch(/<form>.*Password for Delta<input type="password" class="unlock-password"/s);
      expect(body).toMatch(/<input type="checkbox" role="switch" checked><span>Keep it on Delta for next time<\/span>/);
      expect(body).toMatch(/<button type="submit"[^>]*data-option="unlock"/);
      expect(body).toMatch(/<button type="button"[^>]*data-option="no"/);
      for (const [, script] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) expect(() => new Function(script!)).not.toThrow();
    });

    test("with a password kept it is the question and its two answers; a card that is back says why", () => {
      const html = own();
      expect(html).not.toContain('type="password"');
      const back = { ...UNLOCK.fields, reason: { type: "text", text: "That isn't Delta's password. Nothing was typed." } };
      expect(own("Delta", { fields: back })).toContain("That isn&#39;t Delta&#39;s password. Nothing was typed.");
    });

    test("one with a field is answered on MOSS's own card alone, but for \"Not now\"", async () => {
      const store = new frames[app as keyof typeof frames]();
      store.unlocks = entries(true);
      store.fromCore(UNLOCK);
      store.unlocks.want(UNLOCK);
      await store.unlocks.ready(UNLOCK);
      expect(store.unlocks.fieldOf(UNLOCK.id)).toBe("Delta");
      const signer = { sign: () => new Uint8Array(64) };
      const yes = store.mint(UNLOCK.id, "button:unlock", parent, 7)!;
      expect(store.buildAnswer(yes.token, "unlock", undefined, "p:1:1", signer, "dev")).toEqual({ error: UNLOCK_OWN_CARD_ONLY });
      const no = store.mint(UNLOCK.id, "button:no", parent, 7)!;
      expect("proof" in store.buildAnswer(no.token, "no", undefined, "p:1:1", signer, "dev")).toBe(true);
    });

    test("one without is answered wherever its buttons are", async () => {
      const store = new frames[app as keyof typeof frames]();
      store.unlocks = entries(false);
      store.fromCore(UNLOCK);
      store.unlocks.want(UNLOCK);
      await store.unlocks.ready(UNLOCK);
      const yes = store.mint(UNLOCK.id, "button:unlock", parent, 7)!;
      expect("proof" in store.buildAnswer(yes.token, "unlock", undefined, "p:1:1", { sign: () => new Uint8Array(64) }, "dev")).toBe(true);
    });
  });
}

test("what the page gives with Unlock is a password and the switch, and nothing else is passed on", () => {
  expect(unlockGivenOf({ password: "made up", keep: false, more: 1 })).toEqual({ password: "made up", keep: false });
  for (const v of [undefined, null, "made up", { password: "", keep: true }, { password: "made up" }, { password: "x".repeat(1025), keep: true }]) expect(unlockGivenOf(v)).toBeUndefined();
});

test("the one frame a part places in MOSS Code: the icon, the question and the note, no answer in it", () => {
  const html = codePages.accessFieldPage({ cardId: CARD.id, token: "t".repeat(43), access: accessCardOf(CARD)!, icon: PNG });
  expect(html).toContain('class="access"');
  expect(html).toContain("This app can run commands.");
  expect(html).toContain("Always allow counts for all bots and agents.");
  expect(html).not.toContain('class="seal-button"');
});
