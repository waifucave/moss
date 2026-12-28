// The answers of a coding session's permission card, in a real window: a note written in the card and the key that allows it, and the menu's row that
// allows the step and raises the session's level; and a card with Settings or a menu opened over it. The key goes through the window's own input (main's `sendInputEvent`) and the focused page, the row is a trusted click in the
// app's own sealed frame.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const CARD_ANSWERS_STEP = "a permission card's answers in a coding session: a note written in the card and the key that allows it (Command or Ctrl with Return) run the step and bring the note to the agent; a note whose request is over before it was answered (the person stopped the turn) is said not to have gone, with its words, and goes when the person sends it; the arrow's menu allows the next one and raises the session's level by one; Settings opens over a waiting card, which neither a press nor the key answers while it is covered, and once Settings is closed the same button does; the model's menu opens while a card waits, and with it closed the key answers";

interface Card { id: string; kind: string; session?: string }
interface Said { type?: string; text?: string }

export async function cardAnswersStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined;
  const find = async (selector: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const press = async (what: string, selector: string): Promise<string> => {
    // Where it stands still: a card that has just come moves up a line as its buttons take their room, and one press beside them would be all there is.
    let last: { x: number; y: number } | undefined;
    const at = await until(what, 20_000, async () => {
      const now = await find(selector), rests = now !== undefined && last?.x === now.x && last.y === now.y;
      last = now;
      return rests ? now : undefined;
    });
    await cdp.click(at.doc, at.x, at.y);
    return at.doc;
  };
  const waiting = async (): Promise<Card[]> => (await rpc.request<{ cards: Card[] }>("card.list")).cards.filter((c) => c.session === session);
  /** Asks the agent for one command; its card, once the app's own buttons of it stand in the window. */
  const ask = async (file: string, about: string): Promise<Card> => {
    const input = { command: `touch ${file}`, description: about };
    await rpc.request("session.send", { id: session!, message: { text: `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input }])}`, clientMessageId: randomUUID() } }, 30_000);
    const card = await until(`the card for "${about}"`, 90_000, async () => (await waiting())[0]);
    await until("its Allow once in the window, with the key's caps", 30_000, () => sealed(card, ".seal-button.split .caps"));
    return card;
  };
  /** The sealed frame of `card` that draws `selector`, and the middle of it there. */
  const sealed = async (card: Card, selector: string, text?: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await cdp.documents()) {
      if (!d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`)) continue;
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  /** "Add note", then the words, typed where the app puts the cursor by itself, as a person types them: the field has them. */
  const writeNote = async (words: string, beside = false): Promise<{ doc: string }> => {
    await press("Add note", ".cl-conv-approval__answers > .cl-answer");
    const { doc } = await until("the note's line", 10_000, () => find(".cl-conv-approval__note"));
    const field = () => cdp.evaluate(doc, `(() => { const f = document.querySelector(".cl-conv-approval__note"); const at = document.activeElement; return JSON.stringify({ here: f !== null && at === f, at: at === null ? "" : at.tagName + "." + at.className, words: f === null ? null : f.value, lost: document.querySelector(".cl-conv-approval__note-lost") !== null }); })()`).then((v) => JSON.parse(String(v)) as { here: boolean; at: string; words: string | null; lost: boolean });
    await until("the cursor in the note", 10_000, async () => ((await field()).here ? true : undefined), async () => JSON.stringify(await field()));
    if (beside) {
      // A press beside it, on the card's own edge, in the moment it came: the cursor stays.
      const at = JSON.parse(String(await cdp.evaluate(doc, `(() => { const n = document.querySelector(".cl-conv-approval__note").getBoundingClientRect(), c = document.querySelector(".cl-conv-approval__card").getBoundingClientRect(); return JSON.stringify({ x: c.left + 6, y: n.top + n.height / 2 }); })()`))) as { x: number; y: number };
      await cdp.click(doc, at.x, at.y);
      await until("the cursor still in the note after a press beside it", 10_000, async () => ((await field()).here ? true : undefined), async () => JSON.stringify(await field()));
    }
    await cdp.send("Input.insertText", { text: words }, doc);
    await until("the words in the note, and the app has them", 10_000, async () => { const f = await field(); return f.words === words && !f.lost ? true : undefined; }, async () => `${JSON.stringify(await field())}; ${lines()}`);
    return { doc };
  };
  const said = async (words: string): Promise<boolean> => (await ctx.history(session!) as Said[]).some((e) => e.type === "user_message" && e.text === words);
  /** What the window says of a note that didn't go. */
  const told = async (): Promise<string> => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, `document.querySelector("[data-left-note]")?.textContent ?? ""`).catch(() => "");
      if (typeof v === "string" && v !== "") return v;
    }
    return "nothing";
  };
  /** What the page heard of the key, for the failure line. */
  let heard: () => Promise<string> = async () => "not asked";
  const lines = () => ctx.appLog().split("\n").filter((l) => /sealed: |card: |keys: /.test(l)).slice(-6).join(" | ");
  const answered = (card: Card, file: string) => until(`the step run (${file})`, 60_000, async () => (!(await waiting()).some((c) => c.id === card.id) && existsSync(join(work, file)) ? true : undefined),
    async () => `waiting: ${JSON.stringify((await waiting()).map((c) => c.id))}; the file is ${existsSync(join(work, file)) ? "there" : "not there"}; the page: ${await heard().catch(() => "?")}; ${lines()}`);
  const work = join(ctx.userHome, "card-answers");
  /** One press of a person's reaches the app's own input and the page that has the focus. The harness's (`sendInputEvent`) stops at the window's outer
   *  page, so its other half, the key in the focused page, is dispatched there once the app has seen the first. */
  const key = async (doc: string): Promise<void> => {
    const mac = process.platform === "darwin";
    const seen = () => ctx.appLog().split(`keys: pressed ${mac ? "meta" : "control"}+Return in the window`).length;
    const before = seen();
    ctx.pressKey!("Return", [mac ? "meta" : "control"]);
    for (let i = 0; seen() === before; i++) { if (i > 100) fail(`the app didn't see the press: ${lines()}`); await sleep(100); }
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: mac ? 4 : 2 }, doc);
  };
  const gone = async (selector: string): Promise<true | undefined> => ((await find(selector)) === undefined ? true : undefined);

  try {
    if (ctx.pressKey === undefined) fail("this run can't press a key in the window (no MOSS_TEST_KEY_FILE)");
    const home = (await rpc.request<{ computers: { name: string; link?: string }[] }>("computer.list", {})).computers.find((c) => c.link === "self") ?? fail("computer.list has no computer of its own");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the coding session");
    mkdirSync(work, { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: home.name, root: `home/${home.name}/card-answers`, model }, 60_000)).session;
    await rpc.request("session.setLevel", { id: session, level: "ask" });
    ctx.setMainFront?.(true);
    await toSessionTab(ctx, session);

    // 1. A note, then the key: the step runs, and the agent has the note as the person's message.
    const first = await ask("first.txt", "Create the first file");
    const doc = await writeNote("Name the next one after it");
    // The card is in sight for a moment first, as it is when a person has written something.
    await sleep(1_500);
    await cdp.evaluate(doc.doc, `(() => { window.__heard = []; window.addEventListener("keydown", (e) => window.__heard.push([e.key, e.ctrlKey, e.metaKey, e.defaultPrevented].join(" ")), true); })()`);
    heard = () => cdp.evaluate(doc.doc, `JSON.stringify({ heard: window.__heard, at: document.activeElement?.className ?? "", keyed: document.querySelectorAll("[data-answer-key]").length, note: document.querySelector(".cl-conv-approval__note")?.value })`).then(String);
    await key(doc.doc);
    await answered(first, "first.txt");
    await until("the note as the person's message", 20_000, async () => (await said("Name the next one after it")) ? true : undefined, async () => `the window says: ${await told()}; ${lines()}`);
    done.push("a note written in the card and one press of the key ran the step, and the agent has the note as the person's message");
    // The next request starts a turn of its own: sent while this one still ran, it would be folded into it, and the scripted model asks for no second step.
    const status = async () => (await rpc.request<{ session: { status?: string } }>("session.get", { id: session! })).session.status;
    const rested = async (what: string) => {
      let rests = 0;
      await until(what, 60_000, async () => { rests = (await status()) === "idle" ? rests + 1 : 0; return rests >= 3 ? true : undefined; }, async () => `the engine says ${String(await status())}`);
    };
    await rested("the first turn's end");
    if ((await told()) !== "nothing") fail(`the note went, and the window says: ${await told()}`);

    // 2. A note whose request is over before it was answered, since the person stopped the turn: they are told, with their words, and send them with one press.
    const left = await ask("left.txt", "Create a file that isn't wanted");
    await writeNote("Leave the tests alone", true);
    await rpc.request("session.interrupt", { id: session });
    await until("the stopped turn's card gone", 30_000, async () => (!(await waiting()).some((c) => c.id === left.id) ? true : undefined));
    await until("the window says the note didn't go, with its words", 30_000, async () => ((await told()).includes("Leave the tests alone") ? true : undefined), async () => `the window says: ${await told()}; ${lines()}`);
    if (await said("Leave the tests alone")) fail("the note is in the conversation, and the window says it didn't go");
    await rested("the stopped turn's end");
    await press("the notice's Send", "[data-left-note] .cl-answer[data-main]");
    await until("the note as the person's message, sent by itself", 30_000, async () => (await said("Leave the tests alone")) ? true : undefined, async () => `the window says: ${await told()}; ${lines()}`);
    await until("nothing more said of it", 20_000, async () => ((await told()) === "nothing" ? true : undefined), told);
    done.push("a note whose request was over with the stopped turn was said not to have gone, with its words, and one press sent it");
    await rested("that message's turn's end");

    // 3. Settings over a waiting card: it opens, the card is answered by nothing while it is covered, and by its own button once Settings is closed.
    const under = await ask("under.txt", "Create a file with Settings open");
    /** The card's Allow once in the conversation (never the app's own card, which comes up where one's buttons are covered). */
    const allow = async (card: Card) => {
      for (const d of await cdp.documents()) {
        if (!d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`) || d.url.includes("/own?")) continue;
        const c = await cdp.centerOf(d.session, ".seal-button[data-kind=approve]:not([data-remember])").catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    };
    const showing = (card: Card): boolean | undefined => {
      const said = ctx.appLog().split("\n").filter((l) => l.includes(`sealed: ${card.id} button:approve `) && / (not )?visible in /.test(l)).at(-1);
      return said === undefined ? undefined : !said.includes("not visible");
    };
    await until("the card's buttons showing", 30_000, async () => (showing(under) === true ? true : undefined), async () => lines());
    const button = await until("its Allow once in the conversation", 20_000, () => allow(under));
    const SETTINGS = ".cl-window__dialog .cl-settings";
    const settings = await press("the Settings button", "button[aria-label=Settings]");
    await until("Settings open over the waiting card", 20_000, () => find(SETTINGS), async () => lines());
    await until("the card's buttons covered", 30_000, async () => (showing(under) === false ? true : undefined), async () => lines());
    await cdp.click(button.doc, button.x, button.y);
    await sleep(2_500);
    if (await find(SETTINGS) === undefined) { await press("the Settings button again", "button[aria-label=Settings]"); await until("Settings open again", 20_000, () => find(SETTINGS)); }
    await key(settings);
    await sleep(2_500);
    if (existsSync(join(work, "under.txt")) || !(await waiting()).some((c) => c.id === under.id)) fail(`a card with Settings over it was answered: ${lines()}`);
    await press("Settings' cross", ".cl-window__dialog .cl-settings__close");
    await until("Settings closed", 10_000, () => gone(SETTINGS));
    await until("the card's buttons showing again", 30_000, async () => (showing(under) === true ? true : undefined), async () => lines());
    await sleep(1_500);
    const same = await until("the same button in the conversation", 20_000, () => allow(under));
    if (same.doc !== button.doc) fail("the card's button was drawn anew while Settings was open");
    await cdp.click(same.doc, same.x, same.y);
    await answered(under, "under.txt");
    done.push("Settings opened over a waiting card, a press where its button stands and the key answered nothing, and with Settings closed the same button did");
    await rested("that step's turn's end");

    // 4. The model's menu while a card waits; closed again, the key answers.
    const beside = await ask("menu.txt", "Create a file after a look at the models");
    const pill = await press("the model", ".cl-composer button[aria-label^='Model:']");
    await until("the model's menu open while the card waits", 20_000, () => find("[role=menu] [role=menuitemradio]"), async () => lines());
    if (!(await waiting()).some((c) => c.id === beside.id)) fail("the card is gone with the menu open");
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, pill);
    await until("the menu closed", 10_000, () => gone("[role=menu]"));
    await until("the card's buttons showing", 30_000, async () => (showing(beside) === true ? true : undefined), async () => lines());
    await sleep(1_500);
    await key(pill);
    await answered(beside, "menu.txt");
    done.push("the model's menu opened while a card waited, and with it closed the key answered");
    await rested("that step's turn's end");

    // 5. The menu: the row that allows this step and raises the level by one.
    const second = await ask("second.txt", "Create the second file");
    await press("the arrow", ".cl-answer-split__arrow");
    const row = await until("the menu's row for the next level", 20_000, () => sealed(second, ".seal-button.row-look .label", "Allow and switch to Ask if risky"), async () => lines());
    await sleep(1_500);
    await cdp.click(row.doc, row.x, row.y);
    await answered(second, "second.txt");
    const level = async () => (await rpc.request<{ session: { level?: string } }>("session.get", { id: session! })).session.level;
    await until("the session a level higher", 20_000, async () => ((await level()) === "ask-risky" ? true : undefined), async () => `the engine says ${String(await level())}; ${lines()}`);
    done.push("the arrow's menu allowed the next step and put the session a level higher");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    ctx.setMainFront?.(false);
    for (const c of await waiting().catch(() => [] as Card[])) await ctx.denyCard(c.id).catch(() => undefined);
    if (session !== undefined) await rpc.request("session.stop", { id: session }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
