// A card that asks whether an app may be used, in both apps' main processes: the small page each draws, the one frame MOSS Code's parts
// place, and when the app counts the card as in place (its other answers are behind "More options").
import { describe, expect, test } from "bun:test";
import { accessCardOf, shortAccessCardOf, UNLOCK_ENTRY_SCRIPT, type UnlockField, UNLOCK_OWN_CARD_ONLY, UnlockEntries, unlockGivenOf } from "@waifucave/moss-protocol";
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
  say: { ask: "Unlock Delta?", labels: {}, said: ["title", "computer"], title: "Unlock Delta?", line: "Alpha needs Delta's screen, and it is locked. MOSS types your password and locks Delta again when Alpha is done.", always: "Always allow counts for Alpha on Delta.", acts: ["reason"] },
  fields: { title: { type: "text", text: "Unlock Delta?" }, computer: { type: "text", text: "Studio" } },
  options: [{ id: "unlock", kind: "approve" as const, label: "Unlock once" }, { id: "always", kind: "approve" as const, label: "Always allow" }, { id: "no", kind: "deny" as const, label: "Not now" }],
};
const entries = (field: boolean) => new UnlockEntries(async () => ({ computer: "Delta", field, ask: "0".repeat(24), key: "k".repeat(43) }));

for (const [app, p] of Object.entries(pages)) {
  const own = (unlock?: UnlockField, over: Record<string, unknown> = {}) => p.ownCardPage({ cardId: UNLOCK.id, token: "t".repeat(43), origin: "bot", issuedAt: 0, expiresAt: null, fields: UNLOCK.fields, options: UNLOCK.options, computer: "Studio", access: shortAccessCardOf({ ...UNLOCK, ...over })!, ...(unlock === undefined ? {} : { unlock }) } as never);
  describe(`${app}: the card that asks to unlock a screen`, () => {
    test("the question, who needs it, the password's field, the three answers in view and whom Always allow counts for", () => {
      const html = own({ computer: "Delta", kept: false }), body = html.slice(html.indexOf("<main"));
      expect(body).toContain("Unlock Delta?");
      expect(body).toContain("MOSS types your password and locks Delta again when Alpha is done.");
      expect(body).toMatch(/<form>.*Password for Delta<input type="password" class="unlock-password"/s);
      expect(body).not.toContain('type="checkbox"');
      expect(body).not.toContain("<details");
      expect(body).toContain("Always allow counts for Alpha on Delta.");
      expect([...body.matchAll(/<button type="(\w+)"[^>]*data-option="(\w+)"[^>]*>\s*<span class="label">([^<]+)/g)].map((m) => m.slice(1))).toEqual([["submit", "unlock", "Unlock once"], ["submit", "always", "Always allow"], ["button", "no", "Not now"]]);
      for (const [, script] of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) expect(() => new Function(script!)).not.toThrow();
    });

    test("with a password kept it says that Always allow needs none; an older engine's card with none to type has no field; a card that is back says why", () => {
      const html = own({ computer: "Delta", kept: true });
      expect(html).toContain("Always allow needs no password: Delta keeps one.");
      expect(html).toContain('type="password"');
      expect(own()).not.toContain('type="password"');
      const back = { ...UNLOCK.fields, reason: { type: "text", text: "That isn't Delta's password. Nothing was typed." } };
      expect(own({ computer: "Delta", kept: false }, { fields: back })).toContain("That isn&#39;t Delta&#39;s password. Nothing was typed.");
    });

    test("one with a field is answered on MOSS's own card alone, but for \"Not now\"", async () => {
      const store = new frames[app as keyof typeof frames]();
      store.unlocks = entries(true);
      store.fromCore(UNLOCK);
      store.unlocks.want(UNLOCK);
      await store.unlocks.ready(UNLOCK);
      expect(store.unlocks.fieldOf(UNLOCK.id)).toEqual({ computer: "Delta", kept: false });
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

/** The card about a question of macOS (engine: approvals/question-card.ts), as the engine sends it. */
const QUESTION = {
  ...CARD, id: "card_question", access: "foreground" as const, accessRow: "opensky:system-question",
  say: { ask: "Answer macOS on Delta?", labels: { reason: "Why", detail: "macOS asks" }, said: ["title", "computer"], title: "Answer macOS on Delta?", line: "Alpha wants the answer “Open”.", acts: ["detail", "reason"],
    always: "Always allow counts for Alpha on Delta. MOSS can then open programs and give them access to this Mac without asking you." },
  fields: { title: { type: "text", text: "Answer macOS on Delta?" }, reason: { type: "text", text: "Alpha: “I need it to run your command.”" }, detail: { type: "text", text: "macOS: “claude” is an app downloaded from the Internet. Are you sure you want to open it?" }, computer: { type: "text", text: "Delta" } },
  options: [{ id: "b0", kind: "approve" as const, label: "Cancel" }, { id: "b1", kind: "approve" as const, label: "Open" }, { id: "always", kind: "approve" as const, label: "Always allow" }, { id: "no", kind: "deny" as const, label: "Not now" }],
};
for (const [app, p] of Object.entries(pages)) {
  const own = (language?: string) => { const html = p.ownCardPage({ cardId: QUESTION.id, token: "t".repeat(43), origin: "bot", issuedAt: 0, expiresAt: null, fields: QUESTION.fields, options: QUESTION.options, computer: "Delta", access: shortAccessCardOf(QUESTION)!, ...(language === undefined ? {} : { language }) } as never); return html.slice(html.indexOf("<main")); };
  const buttons = (body: string) => [...body.matchAll(/<button [^>]*?(data-secondary="yes")?\s*data-option="(\w+)"[^>]*>\s*<span class="label">([^<]+)/g)].map((m) => [m[2], m[3], m[1] !== undefined]);
  describe(`${app}: the card about a question of macOS`, () => {
    test("the bot's words, macOS's in a box of their own, its buttons with none drawn as the one to press, and what Always allow does", () => {
      const body = own();
      expect(body).toMatch(/Alpha wants the answer “Open”\..*Alpha: “I need it to run your command\.”.*class="access-asks".*macOS asks.*“claude” is an app downloaded from the Internet\..*MOSS can then open programs/s);
      expect(body).not.toContain("macOS: ");
      expect(buttons(body)).toEqual([["b0", "Cancel", true], ["b1", "Open", true], ["always", "Always allow", false], ["no", "Not now", false]]);
    });

    test("macOS's buttons stand together, and MOSS's own two after them in one quiet look", () => {
      const groups = own().split('<div class="access-of">').slice(1).map((g) => [...g.matchAll(/class="seal-button"( data-own="yes")?( data-secondary="yes")? data-option="(\w+)"/g)].map((m) => [m[3], m[1] !== undefined]));
      expect(groups).toEqual([[["b0", false], ["b1", false]], [["always", true], ["no", true]]]);
    });

    test("in Japanese MOSS's words are said so; macOS's and the bot's stay as they are, its buttons too", () => {
      const body = own("ja");
      for (const words of ["DeltaでmacOSの質問に答えますか？", "Alphaは「Open」という答えを希望しています。", "macOSの質問", "「常に許可」はDeltaでのAlphaだけに適用されます。", "Alpha: “I need it to run your command.”", "“claude” is an app downloaded from the Internet. Are you sure you want to open it?"]) expect(body).toContain(words);
      expect(buttons(body).map((b) => b[1])).toEqual(["Cancel", "Open", "常に許可", "今はしない"]);
    });
  });
}

test("the page asks for the password with Unlock once, and with Always allow where none is kept", () => {
  const press = (kept: boolean, value: string, option: string) => {
    const field = { value, focus: () => {} }, hint = { textContent: "" };
    const box = { querySelector: () => field, dataset: { empty: "Enter Delta's password first.", ...(kept ? { kept: "yes" } : {}) } };
    const document = { querySelector: (s: string) => (s === ".unlock-entry" ? box : hint), addEventListener: () => {} };
    return [new Function("document", "addEventListener", `${UNLOCK_ENTRY_SCRIPT}; return unlockGiven(${JSON.stringify(option)});`)(document, () => {}), hint.textContent];
  };
  const asks = [undefined, "Enter Delta's password first."];
  expect([press(false, "", "unlock"), press(true, "", "unlock"), press(false, "", "always"), press(true, "", "always")]).toEqual([asks, asks, asks, [null, ""]]);
  expect([press(false, "made up", "unlock"), press(true, "made up", "always")]).toEqual([[{ password: "made up" }, ""], [{ password: "made up" }, ""]]);
});

test("what the page gives with a yes is a password, and nothing else is passed on: whether it is kept is the answer's to say", () => {
  expect(unlockGivenOf({ password: "made up", keep: true, more: 1 })).toEqual({ password: "made up", keep: false });
  for (const v of [undefined, null, "made up", { password: "" }, { password: 1 }, { password: "x".repeat(1025) }]) expect(unlockGivenOf(v)).toBeUndefined();
});

test("the one frame a part places in MOSS Code: the icon, the question and the note, no answer in it", () => {
  const html = codePages.accessFieldPage({ cardId: CARD.id, token: "t".repeat(43), access: accessCardOf(CARD)!, icon: PNG });
  expect(html).toContain('class="access"');
  expect(html).toContain("This app can run commands.");
  expect(html).toContain("Always allow counts for all bots and agents.");
  expect(html).not.toContain('class="seal-button"');
});
