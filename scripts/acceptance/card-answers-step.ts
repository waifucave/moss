// The answers of a coding session's permission card, in a real window: a note written in the card and the key that allows it, and the menu's row that
// allows the step and raises the session's level. The key goes through the window's own input (main's `sendInputEvent`) and the focused page, the row is a trusted click in the
// app's own sealed frame.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const CARD_ANSWERS_STEP = "a permission card's answers in a coding session: a note written in the card and the key that allows it (Command or Ctrl with Return) run the step and bring the note to the agent; the arrow's menu allows the next one and raises the session's level by one";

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
    const at = await until(what, 20_000, () => find(selector));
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
  /** What the page heard of the key, for the failure line. */
  let heard: () => Promise<string> = async () => "not asked";
  const lines = () => ctx.appLog().split("\n").filter((l) => /sealed: |card: |keys: /.test(l)).slice(-6).join(" | ");
  const answered = (card: Card, file: string) => until(`the step run (${file})`, 60_000, async () => (!(await waiting()).some((c) => c.id === card.id) && existsSync(join(work, file)) ? true : undefined),
    async () => `waiting: ${JSON.stringify((await waiting()).map((c) => c.id))}; the file is ${existsSync(join(work, file)) ? "there" : "not there"}; the page: ${await heard().catch(() => "?")}; ${lines()}`);
  const work = join(ctx.userHome, "card-answers");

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
    await press("Add note", ".cl-conv-approval__answers > .cl-answer");
    const doc = await until("the note's line", 10_000, () => find(".cl-conv-approval__note"));
    await cdp.click(doc.doc, doc.x, doc.y);
    await cdp.send("Input.insertText", { text: "Name the next one after it" }, doc.doc);
    // The card is in sight for a moment first, as it is when a person has written something.
    await sleep(1_500);
    await cdp.evaluate(doc.doc, `(() => { window.__heard = []; window.addEventListener("keydown", (e) => window.__heard.push([e.key, e.ctrlKey, e.metaKey, e.defaultPrevented].join(" ")), true); })()`);
    heard = () => cdp.evaluate(doc.doc, `JSON.stringify({ heard: window.__heard, at: document.activeElement?.className ?? "", keyed: document.querySelectorAll("[data-answer-key]").length, note: document.querySelector(".cl-conv-approval__note")?.value })`).then(String);
// One press of a person's reaches the app's own input and the page that has the focus. The harness's (`sendInputEvent`) stops at the window's outer
    // page, so its other half, the key in the focused note, is dispatched there once the app has seen the first.
    const mac = process.platform === "darwin";
    const seen = () => ctx.appLog().split(`keys: pressed ${mac ? "meta" : "control"}+Return in the window`).length;
    const before = seen();
    ctx.pressKey!("Return", [mac ? "meta" : "control"]);
    for (let i = 0; seen() === before; i++) { if (i > 100) fail(`the app didn't see the press: ${lines()}`); await sleep(100); }
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: mac ? 4 : 2 }, doc.doc);
    await answered(first, "first.txt");
    await until("the note as the person's message", 20_000, async () => (await ctx.history(session!) as Said[]).some((e) => e.type === "user_message" && e.text === "Name the next one after it") ? true : undefined, async () => lines());
    done.push("a note written in the card and one press of the key ran the step, and the agent has the note as the person's message");
    // The next request starts a turn of its own: sent while this one still ran, it would be folded into it, and the scripted model asks for no second step.
    const status = async () => (await rpc.request<{ session: { status?: string } }>("session.get", { id: session! })).session.status;
    let rests = 0;
    await until("the first turn's end", 60_000, async () => { rests = (await status()) === "idle" ? rests + 1 : 0; return rests >= 3 ? true : undefined; }, async () => `the engine says ${String(await status())}`);

    // 2. The menu: the row that allows this step and raises the level by one.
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
