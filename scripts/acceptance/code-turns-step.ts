// Stopping a turn in MOSS Code's real window as a person does, in the middle of its words, of a command and of a card; and what a very wide and very
// long reply does to the conversation at the three text sizes, with its folded parts opened and its table selected. It goes on past what it finds and
// fails once, with all of it. What the transcript's widths show is said in the row's words and fails nothing: it is looked at, not gated.
import { randomUUID } from "node:crypto";
import { TEXT_SIZE_KEY, TEXT_SIZE_PLUGIN, type TextSize } from "../../apps/desktop/src/main/text-size";
import { picture } from "./code-voice-step";
import { clickTree, fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { answersTo } from "./fake-anthropic";
import { ensureCodingSession, toCodingSession } from "./ui-steps";

export const CODE_TURNS_STEP = "stopping a turn in MOSS Code: Escape pressed twice in the middle of its words, Stop pressed twice in the middle of a command, and Stop reached by the keyboard while its card waits each end the turn with nothing said to have failed, and the next message is answered; a reply with a very wide table and a very long line is walked at the three text sizes, its table selected whole";

const BOX = ".cl-composer textarea";
const STOP = ".cl-composer__stop";
const HERE = ".cl-agent-tab[data-place=main]";
const WIDE_ASKED = "walk-turns: show me the wide one";
const COLUMNS = Array.from({ length: 12 }, (_, i) => `column_${i + 1}_with_a_long_name`);
const REPLY = [
  "Here is the wide one. 表はとても横に長いです。",
  "",
  `| ${COLUMNS.join(" | ")} |`,
  `| ${COLUMNS.map(() => "---").join(" | ")} |`,
  ...Array.from({ length: 30 }, (_, r) => `| ${COLUMNS.map((_, c) => (c === 0 ? `row ${r + 1}` : c === 11 ? "おわり" : `cell-${r + 1}-${c + 1}`)).join(" | ")} |`),
  "",
  "```ts",
  `const one = "${"verylongwithoutanybreak".repeat(30)}";`,
  "```",
  "",
  `A word with no break: ${"nagainamae".repeat(40)}`,
  "",
  ...Array.from({ length: 80 }, (_, i) => `${i + 1}. line number ${i + 1} of a long list 🎉`),
  "",
  "walk-turns-end",
].join("\n");

/** What reaches past the conversation's own width, outside anything that scrolls sideways. */
const PAST = `(() => {
  const view = document.querySelector('.cl-conv__viewport'); if (!view) return null;
  const right = view.getBoundingClientRect().right;
  const scrolls = (e) => { for (let p = e.parentElement; p && p !== view; p = p.parentElement) { const x = getComputedStyle(p).overflowX; if (x !== 'visible') return true; } return false; };
  const past = [...view.querySelectorAll('p, li, table, pre, button, h1, h2, h3')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > right + 1 && !scrolls(e); });
  return { sideways: view.scrollWidth - view.clientWidth, past: past.slice(0, 4).map((e) => e.tagName.toLowerCase() + ' ' + (e.textContent || '').trim().slice(0, 30)) };
})()`;

export async function codeTurnsStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [], found: string[] = [], seen: string[] = [];
  const session = (await ensureCodingSession(ctx)) ?? fail("this run could not start a coding session");
  const open = async () => { await toSessionTab(ctx); await toCodingSession(cdp, session, (what, selector, text, ms) => clickTree(cdp, what, selector, text, ms)); };
  const holding = async (selector: string): Promise<string | undefined> => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e !== null && e.getClientRects().length > 0; })()`).catch(() => false)) === true) return d.session;
    return undefined;
  };
  const drawn = (what: string, selector: string) => until(what, 30_000, () => holding(selector));
  const read = async (selector: string, js: string): Promise<unknown> => {
    const doc = await holding(selector);
    return doc === undefined ? undefined : cdp.evaluate(doc, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return ${js}; })()`);
  };
  const words = async () => String((await read(HERE, "e.innerText")) ?? "");
  const view = async () => (await rpc.request<{ session: { status?: string; level?: string } }>("session.get", { id: session })).session;
  const idle = (what: string) => until(what, 30_000, async () => ((await view()).status === "idle" ? true : undefined), async () => `the session is ${(await view()).status}`);
  const busy = (what: string) => until(what, 60_000, async () => ((await view()).status === "prompting" ? true : undefined), async () => `the session is ${(await view()).status}`);
  const say = (text: string) => rpc.request("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const press = async (doc: string, key: "Enter" | "Escape") => {
    const code = key === "Enter" ? 13 : 27;
    await cdp.send("Input.dispatchKeyEvent", { type: key === "Enter" ? "keyDown" : "rawKeyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) }, doc);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code }, doc);
  };
  /** A message typed in the box and sent with Return, as a person sends it. */
  const type = async (text: string) => {
    const doc = await drawn("the message box", BOX);
    await cdp.evaluate(doc, `document.querySelector('${BOX}').focus()`);
    await cdp.send("Input.insertText", { text }, doc);
    await press(doc, "Enter");
  };
  /** After a stop: the session at rest, no Stop left, nothing said to have failed, and the next message answered. */
  const after = async (what: string): Promise<string> => {
    await idle(`the turn ended after ${what}`);
    await until(`Stop gone after ${what}`, 10_000, async () => ((await holding(STOP)) === undefined ? true : undefined));
    const said = await words();
    const failed = /couldn[’']t be stopped|wasn[’']t sent|didn[’']t work/i.exec(said)?.[0];
    if (failed !== undefined) fail(`${what}: the window says "${failed}"`);
    const running = Number((await read(HERE, "e.querySelectorAll('.cl-conv-call [data-status=running]').length")) ?? 0);
    const count = (await words()).split("ACCEPTANCE-REPLY-OK").length;
    await type("after the stop, are you there");
    await until(`the next message answered after ${what}`, 60_000, async () => ((await words()).split("ACCEPTANCE-REPLY-OK").length > count ? true : undefined), async () => (await words()).slice(-300));
    await idle("the answered turn over");
    return `${what}: the turn ended, nothing said to have failed${running > 0 ? `, ${running} call(s) still drawn as running` : ""}, and the next message was answered`;
  };
  const part = async (what: string, run: () => Promise<string>) => {
    try { done.push(await run()); }
    catch (err) {
      found.push(`${what}: ${err instanceof Error ? err.message.slice(0, 500) : String(err)}`);
      await picture(ctx, `turns-${what.replace(/\W+/g, "-")}`).catch(() => undefined);
      await rpc.request("session.interrupt", { sessionId: session }).catch(() => undefined);
      await idle("the session at rest again").catch(() => undefined);
    }
  };

  await open();
  await part("stopped in its words", async () => {
    await type("ACCEPTANCE-SLOW");
    await until("the reply's first words", 60_000, async () => ((await words()).includes("ACCEPTANCE-SLOW-PARTIAL") ? true : undefined), async () => (await words()).slice(-300));
    const doc = await drawn("the message box", BOX);
    await cdp.evaluate(doc, `document.querySelector('${BOX}').focus()`);
    await press(doc, "Escape");
    await press(doc, "Escape");
    const line = await after("Escape twice in its words");
    if (!(await words()).includes("ACCEPTANCE-SLOW-PARTIAL")) fail("the words written before the stop are gone");
    return `${line}; the words written before it stay`;
  });

  await part("stopped in a command", async () => {
    await say(`ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: "sleep 120", description: "Wait two minutes" } }])}`);
    await busy("the command's turn");
    await until("the command drawn", 60_000, async () => (/Wait two minutes|sleep 120/.test(await words()) ? true : undefined), async () => (await words()).slice(-300));
    const doc = await drawn("Stop", STOP);
    const at = (await cdp.centerOf(doc, STOP)) ?? fail("Stop has no place");
    await cdp.click(doc, at.x, at.y);
    await cdp.click(doc, at.x, at.y);
    return after("Stop twice in a command");
  });

  await part("stopped at a card", async () => {
    const level = (await view()).level;
    await rpc.request("session.setLevel", { id: session, level: "ask" });
    try {
      await say(`ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: "touch walk-note.txt", description: "Keep a note" } }])}`);
      const card = await until("the card", 90_000, async () => (await rpc.request<{ cards: { id: string; session?: string }[] }>("card.list", {})).cards.find((c) => c.session === session));
      const doc = await drawn("Stop beside the card", STOP);
      await cdp.evaluate(doc, `document.querySelector('${STOP}').focus()`);
      await press(doc, "Enter");
      await idle("the turn ended after Stop by the keyboard");
      await until("the card withdrawn", 15_000, async () => ((await rpc.request<{ cards: { id: string }[] }>("card.list", {})).cards.every((c) => c.id !== card.id) ? true : undefined));
      await until("the card's own buttons gone", 15_000, async () => ((await cdp.documents()).every((d) => !d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`)) ? true : undefined));
      await picture(ctx, "turns-card-stopped");
      return await after("Stop by the keyboard at a card");
    } finally {
      await rpc.request("session.setLevel", { id: session, level: level ?? null, ...(level === "automatic" ? { confirmed: true } : {}) }).catch(() => undefined);
    }
  });

  await part("a wide and long reply", async () => {
    answersTo(WIDE_ASKED, REPLY, "The wide one");
    await say(WIDE_ASKED);
    await until("the wide reply", 90_000, async () => ((await words()).includes("walk-turns-end") ? true : undefined), async () => (await words()).slice(-300));
    await idle("the reply over");
    const sizes: (TextSize | null)[] = ["small", "large", null];
    try {
      for (const size of sizes) {
        await rpc.request("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: size });
        await sleep(2_000);
        const doc = await drawn("the conversation", ".cl-conv__viewport");
        // The folded runs of work are opened, as a person opens them to look.
        await cdp.evaluate(doc, "document.querySelectorAll('.cl-conv-tools__summary[aria-expanded=false], .cl-conv-call__toggle[aria-expanded=false]').forEach((b) => b.click())");
        await sleep(700);
        const past = (await cdp.evaluate(doc, PAST)) as { sideways: number; past: string[] } | null;
        if (past !== null && (past.sideways > 1 || past.past.length > 0)) seen.push(`${size ?? "default"}: the conversation is ${past.sideways} px wider than its room (${past.past.join(", ") || "nothing named"})`);
        await picture(ctx, `turns-wide-${size ?? "default"}`);
      }
    } finally {
      await rpc.request("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: null }).catch(() => undefined);
    }
    const doc = await drawn("the table", ".cl-conv-md__table");
    const selected = String(await cdp.evaluate(doc, "(() => { const t = [...document.querySelectorAll('.cl-conv-md__table table')].at(-1); const r = document.createRange(); r.selectNodeContents(t); const s = getSelection(); s.removeAllRanges(); s.addRange(r); const out = s.toString(); s.removeAllRanges(); return out; })()"));
    for (const want of ["column_1_with_a_long_name", "row 30", "cell-30-11", "おわり"]) if (!selected.includes(want)) fail(`the table selected whole lacks ${want}`);
    if (!selected.includes("row 1\tcell-1-2")) seen.push(`a selected row's cells are not parted by tabs: ${JSON.stringify(selected.slice(selected.indexOf("row 1"), selected.indexOf("row 1") + 40))}`);
    return "a reply with a 12-column table, a 660-character line and 80 numbered lines was drawn at the three text sizes, and its table selects whole";
  });

  await toSessionTab(ctx).catch(() => undefined);
  const looked = seen.length > 0 ? `; looked at: ${seen.join("; ")}` : "";
  if (found.length > 0) fail(`${found.join(" || ")} (passed: ${done.join("; ") || "nothing"}${looked})`);
  return `${done.join("; ")}${looked}`;
}
