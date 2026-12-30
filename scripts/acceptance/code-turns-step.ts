// Stopping a turn in MOSS Code's real window as a person does, in the middle of its words, of a command and of a card; and what a very wide and very
// long reply does to the conversation at the three text sizes, with its folded parts opened and its table selected; the session in a window of its own,
// written in there and that window closed while the session works; and the window's keys with a window up over the page. It goes on past what it finds and
// fails once, with all of it. What the transcript's widths show is said in the row's words and fails nothing: it is looked at, not gated.
// The failure lines of the last part, each made for real, do fail it.
import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TEXT_SIZE_KEY, TEXT_SIZE_PLUGIN, type TextSize } from "../../apps/desktop/src/main/text-size";
import { picture } from "./code-voice-step";
import { MAIN_PAGE_URL } from "./cdp";
import { clickTree, deleteSession, fail, openOwnPanel, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { answersTo } from "./fake-anthropic";
import { ensureCodingSession, toCodingSession } from "./ui-steps";

export const CODE_TURNS_STEP = "stopping a turn in MOSS Code: Escape pressed twice in the middle of its words, Stop pressed twice in the middle of a command, and Stop reached by the keyboard while its card waits each end the turn with nothing said to have failed, and the next message is answered; a reply with a very wide table and a very long line is walked at the three text sizes, its table selected whole; the session opened in a window of its own keeps the words typed in the main one, and closing that window while it works brings back what was typed there, with the turn still running and stoppable; and with New project, a new routine or Tell every session up and words typed, the window's keys leave it and its words; a selected table is copied; Search, New session, New tab and the terminal's key from the message box and with its menu open keep the words; and a waiting session deleted while the bell lists it leaves the list";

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
  // Main sends and interrupts only just after a key or click it saw itself. DevTools' clicks are such, its key presses are not, and the run's own key
  // presser reaches the window's page alone, not the frame the box is in: so a click comes first, and the key at once after it.
  const key = async (doc: string, name: "Enter" | "Escape") => {
    const code = name === "Enter" ? 13 : 27;
    await cdp.send("Input.dispatchKeyEvent", { type: name === "Enter" ? "keyDown" : "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code, ...(name === "Enter" ? { text: "\r", unmodifiedText: "\r" } : {}) }, doc);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code }, doc);
    await sleep(700);
  };
  /** The message box clicked as a person clicks it, so the keys that follow go there. */
  const inBox = async (): Promise<string> => {
    const doc = await drawn("the message box", BOX);
    const at = (await cdp.centerOf(doc, BOX)) ?? fail("the message box has no place");
    await cdp.click(doc, at.x, at.y);
    return doc;
  };
  const clearBox = async () => {
    const doc = await inBox();
    await cdp.evaluate(doc, `document.querySelector('${BOX}').select()`);
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, doc);
  };
  /** A message typed in the box and sent with its button, as a person sends it. */
  const type = async (text: string) => {
    const doc = await inBox();
    await cdp.send("Input.insertText", { text }, doc);
    const send = await until("the send button", 10_000, () => cdp.centerOf(doc, "button.cl-composer__send"));
    await cdp.click(doc, send.x, send.y);
  };
  /** After a stop: the session at rest, no Stop left, nothing said to have failed, and the next message answered. */
  const after = async (what: string): Promise<string> => {
    await idle(`the turn ended after ${what}`);
    await until(`Stop gone after ${what}`, 10_000, async () => ((await holding(STOP)) === undefined ? true : undefined));
    const said = await words();
    const failed = /couldn[’']t be stopped|wasn[’']t sent|didn[’']t work/i.exec(said)?.[0];
    if (failed !== undefined) fail(`${what}: the window says "${failed}"`);
    const running = Number((await read(HERE, "e.querySelectorAll('.cl-conv-call [data-status=running]').length")) ?? 0);
    // An answer drawn after this very message: a long conversation doesn't keep every earlier one drawn, so none are counted.
    // (After a turn stopped in its words the fake model still reads that turn's order in what it is sent, and answers as slowly: that is an answer too.)
    const sent = `after the stop, are you there (${what})`;
    await type(sent);
    await until(`the next message answered after ${what}`, 60_000, async () => {
      const drawn = await words(), at = drawn.lastIndexOf(sent);
      return at >= 0 && /ACCEPTANCE-REPLY-OK|ACCEPTANCE-SLOW-PARTIAL/.test(drawn.slice(at + sent.length)) ? true : undefined;
    }, async () => (await words()).slice(-300));
    if ((await view()).status === "prompting") await rpc.request("session.interrupt", { id: session });
    await idle("the answered turn over");
    return `${what}: the turn ended, nothing said to have failed${running > 0 ? `, ${running} call(s) still drawn as running` : ""}, and the next message was answered`;
  };
  const part = async (what: string, run: () => Promise<string>) => {
    // Words an earlier part left unsent would turn the box's button into Send.
    await clearBox().catch(() => undefined);
    try { done.push(await run()); }
    catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      // Each on a line of its own too: the row's own message is cut short in the log.
      console.error(`walk-turns: ${what}: ${why.replace(/\s+/g, " ").slice(0, 700)}`);
      found.push(`${what}: ${why.replace(/\s+/g, " ").slice(0, 120)}`);
      await picture(ctx, `turns-${what.replace(/\W+/g, "-")}`).catch(() => undefined);
      await rpc.request("session.interrupt", { id: session }).catch(() => undefined);
      await idle("the session at rest again").catch(() => undefined);
    }
  };

  await open();
  await part("stopped in its words", async () => {
    await type("ACCEPTANCE-SLOW");
    await until("the reply's first words", 60_000, async () => ((await words()).includes("ACCEPTANCE-SLOW-PARTIAL") ? true : undefined), async () => (await words()).slice(-300));
    await key(await inBox(), "Escape");
    await key(await inBox(), "Escape");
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
      await drawn("Stop beside the card", STOP);
      const doc = await inBox();
      await cdp.evaluate(doc, `document.querySelector('${STOP}').focus()`);
      await key(doc, "Enter");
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

  await part("the session in a window of its own", async () => {
    await open();
    const HALF = "typed in the main window", MORE = ", and in its own";
    const topOf = (s: string): string => { let at = s; for (let n = 0; n < 16; n++) { const up = cdp.frames.get(at)?.parent; if (up === undefined) break; at = up; } return at; };
    const pages = () => [...cdp.frames.values()].filter((f) => f.type === "page" && f.url === MAIN_PAGE_URL).map((f) => f.session);
    const main = cdp.mainPage() ?? fail("the window's own page isn't there");
    /** The box of the window whose page is `win`. */
    const boxOf = async (win: string): Promise<{ doc: string; value: string } | undefined> => {
      for (const d of await treeDocs(cdp)) {
        if (topOf(d.session) !== win) continue;
        const v = await cdp.evaluate(d.session, `(() => { const e = document.querySelector('${BOX}'); return e && e.getClientRects().length > 0 ? e.value : null; })()`).catch(() => null);
        if (typeof v === "string") return { doc: d.session, value: v };
      }
      return undefined;
    };
    const holds = (win: string, want: string, what: string) => until(what, 30_000, async () => ((await boxOf(win))?.value === want ? true : undefined), async () => `the box holds ${JSON.stringify((await boxOf(win))?.value)}`);
    const typeAtEnd = async (win: string, text: string) => {
      const box = (await boxOf(win)) ?? fail("no message box");
      await cdp.evaluate(box.doc, `(() => { const e = document.querySelector('${BOX}'); e.focus(); e.setSelectionRange(e.value.length, e.value.length); })()`);
      await cdp.send("Input.insertText", { text }, box.doc);
    };
    await until("the message box", 30_000, () => boxOf(main));
    await typeAtEnd(main, HALF);
    await holds(main, HALF, "the words in the main window's box");
    const tab = `.cl-tab[data-tab="${session}"] .cl-tab__main`;
    const at = await until("the session's tab", 30_000, async () => {
      for (const d of await treeDocs(cdp)) { const c = await cdp.centerOf(d.session, tab).catch(() => undefined); if (c !== undefined) return { doc: d.session, ...c }; }
      return undefined;
    });
    for (const type of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, modifiers: 8 }, at.doc);
    const own = await until("the session's own window", 30_000, () => pages().find((p) => p !== main), async () => `${pages().length} window page(s)`);
    await holds(own, HALF, "the words in its own window");
    await typeAtEnd(own, MORE);
    await holds(own, HALF + MORE, "what was added there");
    await say("ACCEPTANCE-SLOW");
    await busy("the turn started while it stands in its own window");
    await sleep(2_500);
    // (A page's own `window.close()` closes nothing here.)
    const target = cdp.frames.get(own)?.targetId ?? fail("its window has no target");
    await cdp.send("Page.close", {}, own).catch(() => undefined);
    // The list of attached pages can keep one that has closed: DevTools says which there are.
    await until("its window closed", 30_000, async () => ((await cdp.send<{ targetInfos: { targetId: string }[] }>("Target.getTargets", {})).targetInfos.some((t) => t.targetId === target) ? undefined : true));
    for (const f of [...cdp.frames.values()]) if (topOf(f.session) === own) cdp.frames.delete(f.session);
    await open();
    await holds(main, HALF + MORE, "both halves in the main window's box");
    if ((await view()).status !== "prompting") fail(`closing its window left the session ${(await view()).status}`);
    // With words in the box its button sends: emptied, it stops.
    const box = (await boxOf(main)) ?? fail("no message box");
    await cdp.evaluate(box.doc, `(() => { const e = document.querySelector('${BOX}'); e.focus(); e.select(); })()`);
    for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }, box.doc);
    await holds(main, "", "the box emptied again");
    const doc = await drawn("Stop in the main window", STOP);
    const stop = (await cdp.centerOf(doc, STOP)) ?? fail("Stop has no place");
    await cdp.click(doc, stop.x, stop.y);
    await idle("the turn ended after Stop in the main window");
    return "the words typed in the main window were in its own window, what was added there was in the main window after that window was closed, and the turn went on and ended on Stop";
  });

  const MOD = process.platform === "darwin" ? "meta" : "control";
  /** A key of the window's pressed in the page, with the system's own modifier. */
  const chord = async (doc: string, key: string, code: string, vk: number, commands?: string[]) => {
    for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers: MOD === "meta" ? 4 : 2, ...(commands !== undefined && type === "keyDown" ? { commands } : {}) }, doc);
  };

  await part("copying from the conversation", async () => {
    await open();
    const doc = await drawn("the table", ".cl-conv-md__table");
    await cdp.evaluate(doc, "(() => { window.__walkCopied = ''; document.addEventListener('copy', () => { window.__walkCopied = getSelection().toString(); }, { once: true }); const t = [...document.querySelectorAll('.cl-conv-md__table table')].at(-1); const r = document.createRange(); r.selectNodeContents(t); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()");
    await chord(doc, "c", "KeyC", 67, ["copy"]);
    await until("the copy command carrying the selected table", 10_000, async () => (String(await cdp.evaluate(doc, "window.__walkCopied")).includes("cell-30-11") ? true : undefined), async () => `the copy carried ${JSON.stringify(String(await cdp.evaluate(doc, "window.__walkCopied")).slice(0, 80))}`);
    await cdp.evaluate(doc, "getSelection().removeAllRanges()");
    // Every Copy says Copied only once the text is written, so each is pressed and the write itself is asked (reading the
    // clipboard stays refused, to this walk too).
    const record = (at: string) => cdp.evaluate(at, "(() => { window.__walkWrote = []; if (window.__walkWraps !== true) { window.__walkWraps = true; const real = navigator.clipboard.writeText.bind(navigator.clipboard); navigator.clipboard.writeText = (t) => { const p = real(t); p.then(() => window.__walkWrote.push('written: ' + t), (e) => window.__walkWrote.push('refused: ' + String(e))); return p; }; } return true; })()");
    const written = async (at: string, what: string, holds: string) => {
      const wrote = await until(`what ${what} wrote`, 15_000, async () => { const w = String(await cdp.evaluate(at, "window.__walkWrote[0] ?? ''")); return w === "" ? undefined : w; });
      if (!wrote.startsWith("written") || !wrote.includes(holds)) fail(`${what} wrote nothing: ${wrote.slice(0, 200)}`);
    };
    const button = async (what: string, selector: string, expected: string) => {
      // The transcript can redraw as it scrolls. Find the same wide answer each time and
      // let its hover actions settle under the pointer before the one press.
      const target = ".cl-conv-bot:has(.cl-conv-md__table) " + selector;
      let over: { x: number; y: number } | undefined;
      const at = await until(what, 10_000, async () => {
        const point = await cdp.evaluate(doc, `(() => {
          const answer = [...document.querySelectorAll('.cl-conv-bot')].find(e => e.textContent.includes('walk-turns-end') && e.getClientRects().length);
          const b = answer?.querySelector(${JSON.stringify(selector)});
          if (!b) return null;
          b.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
          return { x, y, hit: b.contains(document.elementFromPoint(x, y)) && b.matches(${JSON.stringify(target)}) };
        })()`) as { x: number; y: number; hit: boolean } | null;
        if (!point) return undefined;
        if (point.hit && over && Math.abs(point.x - over.x) < 1 && Math.abs(point.y - over.y) < 1) return point;
        over = point;
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y }, doc);
        return undefined;
      });
      await record(doc);
      await cdp.click(doc, at.x, at.y);
      await written(doc, what, expected);
    };
    await button("the code block's Copy", ".cl-conv-code__bar .cl-conv-copy", "verylongwithoutanybreak");
    await button("an answer's Copy", ".cl-conv-bot__actions .cl-conv-copy", "walk-turns-end");
    // A command in the box reads the chat first, then writes.
    const box = await inBox();
    await record(box);
    await type("/copy");
    await written(box, "/copy", "");
    // An item of a menu drawn in the window.
    const side = await drawn("the sidebar", ".cl-sidebar");
    await record(side);
    await clickTree(cdp, "the session's menu", `[data-session-menu="${session}"]`);
    await clickTree(cdp, "More in the session's menu", '[role="menuitem"]', "More");
    await clickTree(cdp, "Copy session ID", '[role="menuitem"]', "Copy session ID");
    await written(side, "the sidebar's Copy session ID", session);
    return "a selected table goes with the copy command; a code block's Copy, an answer's Copy, /copy and the session menu's Copy session ID each wrote their text";
  });

  await part("keys from the message box, and with its menu open", async () => {
    await open();
    if (ctx.pressKey === undefined) fail("this run can't press a key in the window (no MOSS_TEST_KEY_FILE)");
    const DRAFT = "walk-keys: 書きかけの文";
    const held = async (what: string) => { await until(`the draft ${what}`, 15_000, async () => ((await read(BOX, "e.value")) === DRAFT ? true : undefined), async () => `the box holds ${JSON.stringify(await read(BOX, "e.value"))}`); };
    const there = (what: string, selector: string) => until(what, 15_000, () => holding(selector));
    const gone = (what: string, selector: string) => until(what, 15_000, async () => ((await holding(selector)) === undefined ? true : undefined));
    const search = async (doc: string) => {
      await chord(doc, "k", "KeyK", 75);
      const over = await there("the search", ".cl-search");
      for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }, over);
      await gone("the search closed by Escape", ".cl-search");
    };
    const away = async (key: "n" | "t") => {
      ctx.pressKey!(key, [MOD]);
      await there("the New session page", ".cl-new-session, .cv-start__page");
      await chord(await there("the sidebar", ".cl-sidebar"), "[", "BracketLeft", 219);
      await there("the session again, by Back", BOX);
    };
    await cdp.send("Input.insertText", { text: DRAFT }, await inBox());
    await search(await inBox());
    await held("after the search opened and closed from the box");
    await away("n");
    await held("after New session and Back");
    await chord(await inBox(), "j", "KeyJ", 74);
    await there("the terminal, by its key from the box", ".cl-term, .cl-term__hint");
    await held("with the terminal open");
    await chord(await inBox(), "j", "KeyJ", 74);
    await gone("the terminal put away by the same key", ".cl-term, .cl-term__hint");
    const level = (await view()).level;
    const openMenu = async () => {
      const doc = await drawn("the level pill", ".cl-composer__pill[data-level]");
      if ((await holding(".cl-composer__pill[data-level][aria-expanded=true]")) !== undefined) return doc;
      const at = (await cdp.centerOf(doc, ".cl-composer__pill[data-level]")) ?? fail("the level pill has no place");
      await cdp.click(doc, at.x, at.y);
      await there("its menu", ".cl-composer__pill[data-level][aria-expanded=true]");
      return doc;
    };
    await search(await openMenu());
    await held("after the search from an open menu");
    await openMenu();
    await away("t");
    await held("after New tab with a menu open, and Back");
    if ((await view()).level !== level) fail("a key pressed with the level menu open changed the level");
    await clearBox();
    return "from the box and with its level menu open, Search, New session, New tab and the terminal's key each did their own thing and the words stayed";
  });

  await part("a waiting session deleted while the bell's list is open", async () => {
    await open();
    mkdirSync(join(ctx.userHome, "walk-gone"), { recursive: true });
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    const own = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/walk-gone`, model, prompt: "Say hello." }, 30_000)).session;
    let deleted = false;
    try {
      await until("its first turn over", 90_000, async () => ((await rpc.request<{ session: { status?: string } }>("session.get", { id: own })).session.status === "idle" ? true : undefined));
      await rpc.request("session.setLevel", { id: own, level: "ask" });
      await rpc.request("session.send", { id: own, message: { text: `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: "touch walk-gone.txt", description: "Keep a note" } }])}`, clientMessageId: randomUUID() } }, 30_000);
      await until("its card", 90_000, async () => (await rpc.request<{ cards: { session?: string }[] }>("card.list", {})).cards.find((c) => c.session === own));
      const bell = await until("the bell", 30_000, () => holding(".cl-bell__button"));
      const at = (await cdp.centerOf(bell, ".cl-bell__button")) ?? fail("the bell has no place");
      await cdp.click(bell, at.x, at.y);
      const row = `[data-waiting-open="${own}"]`;
      await until("the waiting session in its list", 15_000, () => holding(row));
      await deleteSession(ctx, own);
      deleted = true;
      await until("its card withdrawn", 30_000, async () => ((await rpc.request<{ cards: { session?: string }[] }>("card.list", {})).cards.every((c) => c.session !== own) ? true : undefined));
      await until("its row gone from the list", 15_000, async () => ((await holding(row)) === undefined ? true : undefined));
      await until("the bell no longer saying one waits", 15_000, async () => ((await holding(".cl-bell__button[data-waits]")) === undefined ? true : undefined));
      return "a session waiting with a card and deleted while the bell's list was open left the list, its card withdrawn and the bell quiet";
    } finally {
      if (!deleted) await deleteSession(ctx, own).catch(() => undefined);
    }
  });

  await part("the window's keys with a window up", async () => {
    await open();
    if (ctx.pressKey === undefined) fail("this run can't press a key in the window (no MOSS_TEST_KEY_FILE)");
    const WORDS = "お店の台帳";
    const mod = process.platform === "darwin" ? "meta" : "control";
    const click = (what: string, selector: string, text?: string) => clickTree(cdp, what, selector, text);
    const toPage = async (name: string) => { await toSessionTab(ctx); await click(`the sidebar's ${name}`, ".cl-sidebar__action", name); };
    // A project, whose main conversation has "Tell every session".
    mkdirSync(join(ctx.userHome, "walk-project"), { recursive: true });
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const project = (await rpc.request<{ project: string }>("projects.create", { name: "Walk project", goal: "Keep the walk's notes", backend: "moss-code", computer, root: `home/${computer}/walk-project` }, 120_000)).project;
    const windows: { what: string; field: string; up: () => Promise<unknown> }[] = [
      { what: "New project", field: "#cv-project-name", up: async () => { await toPage("Projects"); await click("New project", "button", "New project"); } },
      { what: "a new routine", field: "#cv-routine-name", up: async () => { await toPage("Routines"); await click("New routine", "button", "New routine"); } },
      { what: "Tell every session", field: ".cl-tell__text", up: async () => { await toPage("Projects"); await click("the project", ".cv-projects__open", "Walk project"); await click("Tell every session", "button[aria-label='Tell every session']"); } },
    ];
    const pageKey = (key: string, code: string, vk: number) => async (doc: string) => { for (const type of ["rawKeyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers: mod === "meta" ? 4 : 2 }, doc); };
    const keys: [string, (doc: string) => Promise<unknown>][] = [
      ["Back", pageKey("[", "BracketLeft", 219)],
      ["Search", pageKey("k", "KeyK", 75)],
      ["New tab", async () => ctx.pressKey!("t", [mod])],
      ["New session", async () => ctx.pressKey!("n", [mod])],
      ["Next tab", async () => ctx.pressKey!("Tab", ["control"])],
      ["Close tab", async () => ctx.pressKey!("w", [mod])],
    ];
    const lost: string[] = [];
    try {
      for (const w of windows) {
        const raise = async (): Promise<string> => {
          await w.up();
          const doc = await drawn(`the window of ${w.what}`, w.field);
          await cdp.evaluate(doc, `(() => { const e = document.querySelector('${w.field}'); e.focus(); e.select(); })()`);
          await cdp.send("Input.insertText", { text: WORDS }, doc);
          return doc;
        };
        let doc = await raise();
        for (const [name, press] of keys) {
          await press(doc);
          await sleep(1_500);
          const at = await holding(w.field);
          if (at !== undefined && (await cdp.evaluate(at, `document.querySelector('${w.field}').value`)) === WORDS) { doc = at; continue; }
          lost.push(`${name} with ${w.what} up`);
          doc = await raise();
        }
        await click("its cross", ".cl-over__close");
        await until(`${w.what} closed`, 10_000, async () => ((await holding(w.field)) === undefined ? true : undefined));
      }
      // With no window up the same key acts, so the rows above saw it arrive and leave the page alone.
      await toPage("Projects");
      ctx.pressKey!("n", [mod]);
      await until("the New session page by its key, no window up", 15_000, async () => ((await holding(".cl-new-session, .cv-start__page")) === undefined ? undefined : true));
    } finally {
      await deleteSession(ctx, project).catch(() => undefined);
    }
    if (lost.length > 0) fail(`these keys took a window and what was typed in it away: ${lost.join(", ")}`);
    return "with New project, a new routine and Tell every session up and words typed in each, Back, Search, New tab, New session, Next tab and Close tab left the window and its words; with none up New session opened its page";
  });

  // Last: the lines a failure draws, each made for real in a session of its own whose folder is then taken away, pictured light and dark.
  await part("what a failure looks like", async () => {
    const folder = join(ctx.userHome, "walk-looks");
    mkdirSync(join(folder, "inner"), { recursive: true });
    writeFileSync(join(folder, "inner", "note.txt"), "a note\n");
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    const own = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/walk-looks`, model, prompt: "Say hello." }, 30_000)).session;
    const press = (what: string, selector: string, text?: string, ms?: number) => clickTree(cdp, what, selector, text, ms);
    const said = async (selector: string, want: RegExp, name: string): Promise<string> => {
      const line = await until(`the line about ${name}`, 30_000, async () => {
        for (const d of await treeDocs(cdp)) {
          const t = await cdp.evaluate(d.session, `[...document.querySelectorAll('${selector}')].filter((e) => e.getClientRects().length > 0).map((e) => e.innerText.trim()).join(' / ')`).catch(() => "");
          if (typeof t === "string" && want.test(t)) return t;
        }
        return undefined;
      });
      await picture(ctx, `walk-looks-${name}`);
      return `${name}: "${line.replace(/\s+/g, " ").slice(0, 120)}"`;
    };
    const lines: string[] = [], missed: string[] = [];
    const look = async (fn: () => Promise<string>) => { try { lines.push(await fn()); } catch (err) { missed.push(err instanceof Error ? err.message.slice(0, 200) : String(err)); } };
    try {
      await toSessionTab(ctx);
      await toCodingSession(cdp, own, press);
      await openOwnPanel(cdp, "Files");
      await until("the folder's row", 30_000, async () => ((await holding(".cl-files__row[data-path$=inner]")) === undefined ? undefined : true));
      // Windows may keep a folder something holds open from being renamed: then these lines aren't made there.
      try { renameSync(folder, `${folder}-gone`); }
      catch (err) { return `the session's folder couldn't be renamed away on this system (${(err as NodeJS.ErrnoException).code ?? "refused"}), so its failure lines weren't made`; }
      await look(async () => {
        await press("the folder that is gone", ".cl-files__row[data-path$=inner]");
        return said(".cl-files__loading", /couldn’t be read/, "files-folder");
      });
      await look(async () => {
        const doc = await drawn("the files' filter", ".cl-files__filter-input");
        await cdp.evaluate(doc, "document.querySelector('.cl-files__filter-input').focus()");
        await cdp.send("Input.insertText", { text: "?note" }, doc);
        for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, doc);
        return said(".cl-files__loading", /search didn’t run/, "files-search");
      });
      await look(async () => {
        await openOwnPanel(cdp, "Terminal");
        return said(".cl-term__hint[data-about=failed]", /./, "terminal");
      });
      await look(async () => {
        await press("the session's menu", `[data-session-menu="${own}"]`);
        await press("Open in", "[role=menuitem]", "Open in");
        await press("Its folder", "[role=menuitem]", "Its folder");
        return said(".cl-sidebar [role=status], .cl-sidebar [role=alert]", /./, "sidebar");
      });
    } finally {
      try { renameSync(`${folder}-gone`, folder); } catch { /* never moved */ }
      await deleteSession(ctx, own).catch(() => undefined);
    }
    if (missed.length > 0) fail(`a failure line did not come with the folder gone: ${missed.join("; ")}`);
    return `with the session's folder gone, ${lines.join("; ") || "no line came"}`;
  });

  await toSessionTab(ctx).catch(() => undefined);
  for (const line of seen) console.error(`walk-turns: looked at: ${line}`);
  for (const line of done) console.error(`walk-turns: passed: ${line}`);
  const looked = seen.length > 0 ? `; looked at: ${seen.join("; ")}` : "";
  if (found.length > 0) fail(`${found.join(" || ")} (passed: ${done.join("; ") || "nothing"}${looked})`);
  return `${done.join("; ")}${looked}`;
}
