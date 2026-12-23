// A coding session's own approval level, set under its box in a real window as a person sets it: the words open the menu, a pick puts a box round them,
// the box's cross follows the environment again, and "Fully automatic" asks first, in the system's own question (which a headless run can't draw: the
// test build takes the answer this row writes into MOSS_TEST_QUESTION_FILE and logs what was asked).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const SESSION_LEVEL_STEP = "a coding session's own approval level, in the row under its box: a press on the words opens the menu and a pick puts a box with a cross round them; the cross follows the environment again; \"Fully automatic\" asks first, Cancel changes nothing and a yes sets it; the engine says the same each time";

/** The answer the unit's app gives main's own question (`yes`; anything else is Cancel), in the run's folder. */
export const UNIT_QUESTION_FILE = "unit-question";

const ROW = ".cl-composer__under";
const WORDS = `${ROW} button[data-level]`;
const CROSS = `${ROW} .cl-composer__follow`;

interface Seen { level: string; words: string; box: boolean; cross: boolean; full: string }

export async function sessionLevelStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined;
  const answer = (a: "yes" | "cancel"): void => writeFileSync(join(ctx.root, UNIT_QUESTION_FILE), a);
  /** The document that shows `selector` (with `text`), and the middle of it. */
  const find = async (selector: string, text?: string): Promise<{ doc: string; x: number; y: number } | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { doc: d.session, ...c };
    }
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string): Promise<void> => {
    const at = await until(what, 20_000, () => find(selector, text), async () => JSON.stringify(await shown()));
    await cdp.click(at.doc, at.x, at.y);
  };
  /** What the row shows of the level. */
  const shown = async (): Promise<Seen | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const s = String(await cdp.evaluate(d.session, `(() => { const e = document.querySelector('${WORDS}'); if (!e) return ''; const own = e.closest('.cl-composer__level'); const cross = document.querySelector('${CROSS}');
        return JSON.stringify({ level: e.dataset.level, words: (e.innerText || '').trim(), box: own?.dataset.own !== undefined, cross: cross !== null && cross.getClientRects().length > 0, full: e.getAttribute('aria-label') || '' }); })()`).catch(() => ""));
      if (s !== "") return JSON.parse(s) as Seen;
    }
    return undefined;
  };
  const engine = async (): Promise<string | undefined> => (await rpc.request<{ session: { level?: string } }>("session.get", { id: session! })).session.level;
  /** The row and the engine both say `level`, in a box or as plain words. */
  const both = (what: string, level: string, own: boolean) => until(what, 20_000, async () => {
    const s = await shown();
    return s !== undefined && s.level === level && s.box === own && s.cross === own && (await engine()) === (own ? level : undefined) ? s : undefined;
  }, async () => `the row shows ${JSON.stringify(await shown())}, the engine says ${String(await engine().catch(() => "unreadable"))}`);
  const pick = async (label: string): Promise<void> => {
    await press("the level's words", WORDS);
    await press(`"${label}" in the menu`, '[role=menu] [role=menuitemradio]', label);
  };
  const asked = (): string[] => ctx.appLog().split("\n").filter((l) => l.includes("test: main asked ")).map((l) => l.slice(l.indexOf("test: main asked ") + 17));

  try {
    const home = (await rpc.request<{ computers: { name: string; level: string; link?: string }[] }>("computer.list", {})).computers.find((c) => c.link === "self") ?? fail("computer.list has no computer of its own");
    if (home.level === "ask" || home.level === "automatic") fail(`the row needs an environment at another level than the ones it picks; ${home.name} is at ${home.level}`);
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the coding session");
    mkdirSync(join(ctx.userHome, "session-level"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: home.name, root: `home/${home.name}/session-level`, model }, 60_000)).session;
    await toSessionTab(ctx, session);
    // A session starts at its environment's level as it is then (the engine notes it down for the session): the same level, so no box.
    const first = await until("the environment's level as plain words", 20_000, async () => {
      const s = await shown(), e = await engine();
      return s !== undefined && s.level === home.level && !s.box && !s.cross && (e === undefined || e === home.level) ? s : undefined;
    }, async () => `the row shows ${JSON.stringify(await shown())}, the engine says ${String(await engine().catch(() => "unreadable"))}`);
    done.push(`a new session shows ${home.name}'s level as plain words, "${first.words}"`);

    await pick("Ask before every action");
    const own = await both("the picked level in its box", "ask", true);
    if (!own.full.includes("Ask before every action")) fail(`the words are read aloud as "${own.full}", without the level's whole name`);
    done.push(`a pick put "${own.words}" in a box with a cross, and the engine has it as the session's own`);

    await press("the box's cross", CROSS);
    await both("plain words again", home.level, false);
    done.push(`the cross took it back: plain words, and the engine follows ${home.name}`);

    const before = asked().length;
    answer("cancel");
    await pick("Fully automatic");
    const q = await until("main's own question", 20_000, async () => asked()[before], async () => ctx.appLog().split("\n").slice(-4).join(" | "));
    if (!q.includes("Set this session to Fully automatic?")) fail(`main asked "${q}"`);
    await sleep(1_500);
    await both("nothing changed after Cancel", home.level, false);
    answer("yes");
    await pick("Fully automatic");
    await until("main's question again", 20_000, async () => asked()[before + 1]);
    const auto = await both("fully automatic, in its box", "automatic", true);
    done.push(`"Fully automatic" asked first: Cancel changed nothing, a yes set it ("${auto.words}" in its box)`);

    await press("the box's cross", CROSS);
    await both("plain words at the end", home.level, false);
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    answer("cancel");
    if (session !== undefined) await rpc.request("session.stop", { id: session }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
