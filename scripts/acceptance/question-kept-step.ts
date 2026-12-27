// A coding session's question the person is in the middle of answering, in the real window: they look at another session and come back, and what they
// ticked and wrote is there; they send it and the agent gets exactly that. One that was answered from elsewhere meanwhile stands answered when they
// come back, and nothing of what they had begun is in it, or in the next question.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const QUESTION_KEPT_STEP = "a coding session's question half answered: two choices ticked and own words written, another session opened and this one again, and they stand; Send gives the agent exactly those; one answered from elsewhere meanwhile stands answered, with nothing left of what was begun, there or in the next question";

const PENDING = ".cl-conv-question[data-state=pending]";
const OPTIONS = ["Search", "Orders", "Receipts"] as const;

/** What the waiting question in the window holds. */
interface Card { ticked: string[]; words: string; send: boolean }

export async function questionKeptStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const sessions: string[] = [];
  const read = async <T>(js: string): Promise<T | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const v = await cdp.evaluate(d.session, js).catch(() => undefined) as T | null | undefined;
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  };
  /** Every question the window shows, for a failure. */
  const seen = async (): Promise<string> => `the questions in the window: ${await read<string>("(() => { const q = [...document.querySelectorAll('.cl-conv-question, .cl-conv-answered')]; return document.querySelector('.cl-agent-tab[data-place=main]') === null ? null : q.map((e) => (e.dataset.state ?? '') + ' ' + e.innerText.replace(/\\s+/g, ' ').slice(0, 160)).join(' | ') || 'none'; })()") ?? "no session's tab"}`;
  const press = async (what: string, selector: string, text?: string): Promise<string> => {
    let last: { doc: string; x: number; y: number } | undefined;
    // What stands still is pressed: words that come in under the card push it up.
    const at = await until(`${what}, standing still`, 30_000, async () => {
      let now: typeof last;
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) { now = { doc: d.session, x: c.x, y: c.y }; break; }
      }
      const was = last;
      last = now;
      if (now !== undefined && was?.doc === now.doc && Math.abs(was.x - now.x) < 1 && Math.abs(was.y - now.y) < 1) return now;
      await sleep(250);
      return undefined;
    }, seen);
    await cdp.click(at.doc, at.x, at.y);
    return at.doc;
  };
  /** The session's tab, by a press on its row. (`toSessionTab` presses Escape first, which stops a turn that waits on a question.) */
  const go = async (id: string): Promise<void> => {
    const row = `.cl-sidebar [data-session=${JSON.stringify(id)}]`;
    const at = await until(`the row of ${id} in the sidebar`, 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.sessionRowCenter(d.session, id).catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    }, seen);
    await cdp.click(at.doc, at.x, at.y);
    await until(`the tab of ${id}`, 20_000, () => read<boolean>(`document.querySelector(${JSON.stringify(`${row}[aria-current], ${row} [aria-current]`)}) !== null && document.querySelector('.cl-agent-tab[data-place=main]') !== null || null`), seen);
  };
  const cardOf = (mark: string) => read<Card>(`(() => { const q = [...document.querySelectorAll('${PENDING}')].find((e) => e.textContent.includes(${JSON.stringify(mark)})); return q === undefined ? null : {
    ticked: [...q.querySelectorAll('[role=checkbox][aria-checked=true] .cl-conv-ask__label bdi')].map((e) => e.textContent), words: q.querySelector('[data-question-own]').value, send: [...q.querySelectorAll('.cl-answer[data-main]')].some((b) => !b.disabled) }; })()`);
  const holds = (what: string, mark: string, ticked: readonly string[], words: string) => until(what, 20_000, async () => {
    const c = await cardOf(mark);
    return c !== undefined && JSON.stringify(c.ticked) === JSON.stringify(ticked) && c.words === words ? c : undefined;
  }, async () => `it holds ${JSON.stringify(await cardOf(mark))}; ${await seen()}`);
  const rests = (id: string) => until(`${id} at rest`, 90_000, async () => ((await rpc.request<{ session: { status?: string } }>("session.get", { id })).session.status === "idle" ? true : undefined));
  /** The agent asks, and the question waits in its session's tab. */
  const ask = async (session: string, mark: string): Promise<{ question: string; callId: string }> => {
    const question = `Which parts first for ${mark}?`;
    const input = JSON.stringify({ questions: [{ question, header: "Parts", multiSelect: true, options: OPTIONS.map((label) => ({ label, description: `The part for ${label.toLowerCase()}` })) }] });
    await rpc.request("session.send", { id: session, message: { text: `ACCEPTANCE-CALL AskUserQuestion ${input}`, clientMessageId: randomUUID() } }, 30_000);
    const asked = await until("the question in the engine's log", 90_000, async () => (await ctx.history(session)).find((e) => e.type === "question_asked" && JSON.stringify(e.questions).includes(mark)));
    await until("the question in its session's tab", 60_000, () => cardOf(mark), seen);
    return { question, callId: String(asked.callId) };
  };
  /** Ticks the choices as they are named and writes the words. */
  const begin = async (mark: string, choices: readonly string[], words: string): Promise<void> => {
    for (const c of choices) await press(`the choice ${c}`, `${PENDING} [role=checkbox]`, c);
    const doc = await press("the own words", `${PENDING} [data-question-own]`);
    await cdp.send("Input.insertText", { text: words }, doc);
    await holds("the choices ticked and the words written", mark, OPTIONS.filter((o) => choices.includes(o)), words);
  };
  const resolved = (session: string, callId: string) => until("the question's end in the engine's log", 60_000, async () => (await ctx.history(session)).find((e) => e.type === "question_resolved" && e.callId === callId), seen);
  const away = async (to: string, mark: string): Promise<void> => {
    await go(to);
    await until("the question off the page while the other session is open", 20_000, async () => ((await cardOf(mark)) === undefined ? true : undefined), seen);
  };

  try {
    const home = (await rpc.request<{ computers: { name: string; link?: string }[] }>("computer.list", {})).computers.find((c) => c.link === "self") ?? fail("computer.list has no computer of its own");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model, so no provider to start the sessions on");
    for (const folder of ["question-kept", "question-kept-other"]) {
      mkdirSync(join(ctx.userHome, folder), { recursive: true });
      const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: home.name, root: `home/${home.name}/${folder}`, model }, 60_000)).session;
      sessions.push(id);
      await ctx.turn(id, `ACCEPTANCE-REPLY ${folder}`, 150_000);
    }
    const [asks, other] = sessions as [string, string];
    await toSessionTab(ctx, asks);
    const mark = () => `KEPT-${randomUUID().slice(0, 6).toUpperCase()}`;

    // 1. Two choices (the later one first) and own words; the other session; back; Send.
    const one = mark(), words = "and the footer, last";
    const first = await ask(asks, one);
    await begin(one, ["Orders", "Search"], words);
    await away(other, one);
    await go(asks);
    const back = await holds("the choices and the words as they were left", one, ["Search", "Orders"], words);
    if (!back.send) fail("the question is answered in part and can't be sent");
    const from = ctx.requests().length;
    await press("Send", `${PENDING} .cl-answer[data-main]`);
    const given = `Orders, Search, ${words}`;
    const end = await resolved(asks, first.callId);
    if (JSON.stringify(end.answers) !== JSON.stringify({ [first.question]: given })) fail(`the engine has the answer ${JSON.stringify(end.answers)}, not ${JSON.stringify({ [first.question]: given })}`);
    const got = await until("the agent's next request with the answer", 60_000, () => ctx.requests().slice(from).find((r) => r.toolResult?.text.includes(one)), async () => `its tool results: ${ctx.requests().slice(from).map((r) => r.toolResult?.text.slice(0, 200)).join(" | ")}`);
    if (!got.toolResult!.text.includes(given)) fail(`the agent was told ${JSON.stringify(got.toolResult!.text.slice(0, 300))}, not "${given}"`);
    const over = (q: string) => read<{ rows: string[]; ticks: number }>(`(() => { const a = [...document.querySelectorAll('.cl-conv-answered')].find((e) => e.textContent.includes(${JSON.stringify(q)})); return a === undefined ? null : { rows: [...a.querySelectorAll('dd')].map((e) => e.innerText.trim()), ticks: a.querySelectorAll('dd svg').length }; })()`);
    // A line of a long conversation is laid out once it comes into view; until then its words read as empty though they are there. An answer that stays empty is red.
    const laidOut = async (q: string) => { const a = await over(q); return a && a.rows.length > 0 && a.rows.every((r) => r !== "") ? a : undefined; };
    const shows = async (q: string) => `the question shows ${JSON.stringify(await over(q))}; ${await seen()}`;
    const drawn = await until("the question answered in its place", 30_000, () => laidOut(one), () => shows(one));
    if (JSON.stringify(drawn.rows) !== JSON.stringify([`Search, Orders, ${words}`]) || drawn.ticks !== 1) fail(`the answered question shows ${JSON.stringify(drawn)}`);
    await rests(asks);
    done.push(`two choices and own words stood after another session was open, and Send gave the agent "${given}"`);

    // 2. Begun here, answered from another connection of the person's while the other session is open.
    const two = mark();
    const second = await ask(asks, two);
    await begin(two, ["Search", "Receipts"], "half a thought");
    await away(other, two);
    await rpc.request("session.answer", { id: asks, callId: second.callId, answers: { [second.question]: "Orders" } }, 30_000);
    await resolved(asks, second.callId);
    await go(asks);
    const elsewhere = await until("the question answered from elsewhere, in its place", 30_000, () => laidOut(two), () => shows(two));
    if (JSON.stringify(elsewhere.rows) !== JSON.stringify(["Orders"])) fail(`answered with Orders from elsewhere, the question shows ${JSON.stringify(elsewhere)}`);
    if (await cardOf(two) !== undefined) fail(`answered from elsewhere, the question still waits in the window: ${await seen()}`);
    await rests(asks);

    // 3. The next question begins with nothing.
    const three = mark();
    await ask(asks, three);
    await holds("the next question with nothing in it", three, [], "");
    done.push("one answered from elsewhere stood answered with that when they came back, and the next question began empty");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    for (const id of sessions) await rpc.request("session.stop", { id }).catch(() => undefined);
  }
}
