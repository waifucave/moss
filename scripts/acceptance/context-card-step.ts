// The context card of a coding session on MOSS's own agent, in a real window, against the run's model server, which counts each of these requests by its
// size (`ACCEPTANCE-COUNTED`): the card's numbers are the engine's and add up; a size picked in its menu counts at once; "Compact session" makes the
// conversation short at rest, as a running turn ends and after a stop, with the smaller number in the open card; and at the picked size it happens by itself.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fail, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const CONTEXT_CARD_STEP = "a coding session's context card: its parts add up to the number the model server counted; a size picked under \"Auto-compact at\" counts at once; \"Compact session\" makes the conversation short at rest, as a running turn ends and after a stop, and the open card shows the smaller number; at the picked size it is made short by itself; the window goes to another session and back, and the box is that session's own at every moment, with the words left there";

const PLAIN = "ACCEPTANCE-COUNTED ACCEPTANCE-REPLY";
/** About `tokens` of words, as the model server counts them. */
const words = (tokens: number): string => "a word or two ".repeat(Math.ceil((tokens * 4) / 14));
/** A model with a window of 200,000, so that a size can be reached in a few turns. */
const MODEL = "claude-haiku-4-5";
const SIZE = 80_000;

interface Context { tokens: number; window: number; place?: { limit: number; room: number }; measured?: boolean; compacting?: string; compactedAt?: number; fill?: { parts: Record<string, number> } }
interface Drawn { of: string; used: string; rows: { part: string; tokens: string }[]; foot: string; size: string }

/** A number as the card writes it: `650.5K`, `1M`. */
export const inTokens = (text: string): number => {
  const m = /([\d.,]+)\s*([KM])?/.exec(text);
  return m === null ? NaN : Number(m[1]!.replaceAll(",", "")) * (m[2] === "M" ? 1_000_000 : m[2] === "K" ? 1_000 : 1);
};

export async function contextCardStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined;
  const find = async (selector: string, text?: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const drawn = async (): Promise<Drawn | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const s = String(await cdp.evaluate(d.session, `(() => { const card = document.querySelector('.cl-composer__context'); if (!card) return ''; const t = (s) => (card.querySelector(s)?.textContent || '').trim();
        return JSON.stringify({ used: t('.cl-composer__context-line > :first-child'), of: t('.cl-composer__context-line > :last-child'), size: t('.cl-composer__context-value'), foot: t('.cl-composer__context-foot [role=status]'),
          rows: [...card.querySelectorAll('.cl-composer__context-part')].map((r) => ({ part: r.querySelector('[data-part]')?.dataset.part || '', tokens: (r.children[2]?.textContent || '').trim() })) }); })()`).catch(() => ""));
      if (s !== "") return JSON.parse(s) as Drawn;
    }
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string): Promise<void> => {
    const at = await until(what, 20_000, () => find(selector, text), async () => JSON.stringify(await drawn()));
    await cdp.click(at.doc, at.x, at.y);
  };
  const engine = async (parts = false): Promise<Context> => (await rpc.request<Context | null>("session.context", { id: session!, ...(parts ? { parts: true } : {}) })) ?? fail("session.context has nothing for the session");
  /** The card and the engine say the same number, and it holds what `is` asks. */
  const both = (what: string, is: (c: Context, d: Drawn) => boolean, ms = 60_000): Promise<{ c: Context; d: Drawn }> => until(what, ms, async () => {
    const c = await engine(), d = await drawn();
    return d !== undefined && Math.abs(inTokens(d.of.replace(/^\D+/, "")) - c.tokens) <= Math.max(60, c.tokens * 0.01) && is(c, d) ? { c, d } : undefined;
  }, async () => `the card shows ${JSON.stringify(await drawn())}, the engine says ${JSON.stringify(await engine().catch(() => "unreadable"))}`);
  const grow = async (name: string): Promise<void> => {
    for (let i = 0; i < 3; i++) await ctx.turn(session!, `${words(8_000)} ${PLAIN} ${name}${i}`, 150_000);
    // The last exchanges are kept as they are: short ones here.
    for (let i = 0; i < 5; i++) await ctx.turn(session!, `${PLAIN} ${name} ${i}`, 150_000);
  };
  const made = (what: string, before: number) => both(what, (c, d) => c.tokens < before / 1.5 && c.compactedAt !== undefined && c.compacting === undefined && d.foot.startsWith("Compacted"));

  /** The window goes to another session and back, in the same box: nothing of the last one stands in it at any moment, and what was written there is back. */
  let second: string | undefined;
  const nextSession = async (computer: string, model: string): Promise<string> => {
    const first = session!;
    mkdirSync(join(ctx.userHome, "context-card-2"), { recursive: true });
    second = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/context-card-2`, model }, 60_000)).session;
    // (A session has a number to show once it had a turn.)
    await ctx.turn(second, `Say hello. ${PLAIN} e`, 150_000);
    // The card stands over the box's right half, and in a narrow window (Windows' runner) over its middle too: it is shut first, as a person does who writes there.
    await press("the meter, to shut the card", ".cl-composer__meter");
    await until("the card shut", 5_000, async () => ((await drawn()) === undefined ? true : undefined));
    const field = await until("the message box", 20_000, () => find(".cl-agent-tab[data-place=main] textarea[data-moss-types-on]"));
    await cdp.click(field.doc, field.x, field.y);
    await cdp.send("Input.insertText", { text: "left here" }, field.doc);
    const wrote = String(await cdp.evaluate(field.doc, "(() => { const f = document.querySelector('.cl-agent-tab[data-place=main] textarea[data-moss-types-on]'); return JSON.stringify({ of: f.getAttribute('data-moss-types-on'), has: document.activeElement === f, draft: f.value }); })()"));
    if (wrote !== JSON.stringify({ of: `message:${first}`, has: true, draft: "left here" })) fail(`what was typed into the first session's box isn't there: ${wrote}`);
    // The window goes on with the card open, so that it would show if it stayed.
    await press("the meter, to open the card again", ".cl-composer__meter");
    await until("the card open again", 20_000, () => drawn());
    // Every state the box is drawn in, as the page has it after each change, with when.
    await cdp.evaluate(field.doc, `(() => {
      const w = window.__box = { pressed: 0, seen: [], last: '', note() {
        const t = document.querySelector('.cl-agent-tab[data-place=main]'), f = t && t.querySelector('textarea[data-moss-types-on]'); if (!f) return;
        const named = (n) => (t.querySelector('[aria-label^="' + n + ': "]')?.getAttribute('aria-label') ?? '').slice(n.length + 2);
        const s = { of: f.getAttribute('data-moss-types-on'), folder: named('Folder'), meter: t.querySelector('.cl-composer__meter') !== null, draft: f.value, high: Math.round(t.querySelector('.cl-composer').getBoundingClientRect().height) };
        const k = JSON.stringify(s); if (k !== w.last) { w.last = k; w.seen.push({ at: performance.now(), ...s }); } } };
      addEventListener('mousedown', () => { w.pressed = performance.now(); w.seen = []; w.last = ''; }, true);
      new MutationObserver(w.note).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); return true; })()`);
    const go = async (to: string, folder: string, draft: string): Promise<string> => {
      await toSessionTab(ctx, to);
      const read = async () => JSON.parse(String(await cdp.evaluate(field.doc, "(window.__box.note(), JSON.stringify(window.__box))"))) as { pressed: number; seen: { at: number; of: string; folder: string; meter: boolean; draft: string; high: number }[] };
      const its = (b: Awaited<ReturnType<typeof read>>) => b.seen.filter((x) => x.of === `message:${to}`);
      const b = await until(`${folder}'s box, read`, 20_000, async () => { const got = await read(); return its(got).some((x) => x.meter) ? got : undefined; }, async () => JSON.stringify(await read()));
      const mine = its(b);
      const wrong = mine.find((x) => x.folder !== folder || x.draft !== draft);
      if (wrong !== undefined) fail(`going to the session in ${folder}, its box stood as ${JSON.stringify(wrong)}`);
      const high = mine.map((x) => x.high);
      return `${Math.round(mine[0]!.at - b.pressed)} ms after the press and read whole after ${Math.round(mine.find((x) => x.meter)!.at - b.pressed)} ms, ${Math.min(...high) === Math.max(...high) ? `${high[0]} px high throughout` : `${Math.min(...high)} to ${Math.max(...high)} px high`}`;
    };
    const there = await go(second, "context-card-2", "");
    if (await drawn() !== undefined) fail("the last session's card still stands open");
    return `another session's box was its own ${there}; back, with the words left there, ${await go(first, "context-card", "left here")}`;
  };

  try {
    const home = (await rpc.request<{ computers: { name: string; link?: string }[] }>("computer.list", {})).computers.find((c) => c.link === "self") ?? fail("computer.list has no computer of its own");
    const alphas = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model, so no provider to start the session on");
    mkdirSync(join(ctx.userHome, "context-card"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: home.name, root: `home/${home.name}/context-card`, model: `${alphas.split("/")[0]}/${MODEL}` }, 60_000)).session;
    await grow("a");
    await toSessionTab(ctx, session);
    await press("the meter under the box", ".cl-composer__meter");
    const first = await both("the card with the engine's number", (c, d) => c.measured === true && d.rows.length > 3);
    const parts = (await engine(true)).fill?.parts ?? fail("the engine names no parts");
    const sum = Object.values(parts).reduce((n, x) => n + x, 0);
    if (sum !== first.c.tokens) fail(`the parts add up to ${sum}, not ${first.c.tokens}`);
    for (const [part, n] of Object.entries(parts).filter(([, n]) => n > 0)) {
      const row = first.d.rows.find((r) => r.part === part);
      if (row === undefined || Math.abs(inTokens(row.tokens) - n) > Math.max(60, n * 0.01)) fail(`the card's ${part} is ${row?.tokens ?? "left out"}, the engine's ${n}`);
    }
    done.push(`${first.d.of}, and its parts add up to it`);

    await press("the size's menu", ".cl-composer__context-value");
    await press("80K in it", ".cl-composer__context-sizes [role=menuitemradio]", "80K");
    const sized = await both("the picked size in the card", (c, d) => c.place?.limit === SIZE && d.of.endsWith("/ 80K") && d.size.startsWith("80K"));
    done.push(`80K picked: ${sized.d.of}, ${sized.d.used}`);

    await press("Compact session", ".cl-composer__context-compact");
    const rest = await made("made short at rest", sized.c.tokens);
    done.push(`Compact session at rest: ${sized.c.tokens} to ${rest.c.tokens}, "${rest.d.foot}"`);

    await grow("b");
    const grown = await both("the grown number in the open card", (c) => c.tokens > rest.c.tokens + 15_000);
    const running = ctx.turn(session, "ACCEPTANCE-COUNTED ACCEPTANCE-STREAM", 150_000);
    running.catch(() => undefined);
    await until("a turn that runs", 20_000, async () => ((await rpc.request<{ session: { status?: string } }>("session.get", { id: session! })).session.status === "prompting" ? true : undefined));
    await press("Compact session while it works", ".cl-composer__context-compact");
    await until("the card says when", 5_000, async () => ((await drawn())?.foot === "Compacts when this turn ends" ? true : undefined), async () => JSON.stringify(await drawn()));
    await running;
    const after = await made("made short as the turn ended", grown.c.tokens);
    done.push(`during a turn: it waited for the end, then ${grown.c.tokens} to ${after.c.tokens}`);

    await grow("c");
    await rpc.request("session.stop", { id: session });
    const stopped = await both("the number of a stopped session", (c) => c.tokens > after.c.tokens + 15_000);
    await press("Compact session after a stop", ".cl-composer__context-compact");
    const again = await made("made short after a stop", stopped.c.tokens);
    done.push(`after a stop: ${stopped.c.tokens} to ${again.c.tokens}`);

    const { limit, room } = sized.c.place!;
    const seen: number[] = [again.c.tokens];
    while (seen.length < 16 && (seen.length < 3 || seen.at(-1)! > seen.at(-2)!)) {
      await ctx.turn(session, `${words(8_000)} ${PLAIN} d${seen.length}`, 150_000);
      seen.push((await engine()).tokens);
    }
    const most = Math.max(...seen);
    // (Each message adds about 8,000: made short is well more than one of them less.)
    if (most - seen.at(-1)! < 12_000) fail(`it was never made short by itself: ${seen.join(", ")}`);
    if (most < limit - room || most > limit || seen.at(-3)! >= limit - room) fail(`made short by itself at another size than the picked one (${limit}, ${room} kept free): ${seen.join(", ")}`);
    await both("the last number in the open card", (c) => c.tokens === seen.at(-1));
    done.push(`by itself at 80K: ${seen.slice(-3).join(", ")}`);
    done.push(await nextSession(home.name, `${alphas.split("/")[0]}/${MODEL}`));
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    for (const id of [session, second]) if (id !== undefined) await rpc.request("session.stop", { id }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
