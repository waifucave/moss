// MOSS Code's Settings in a real window: a window in the middle of the app that Escape, its cross and a press beside it close, unless a text in it
// isn't kept yet; its search; and every page of it in a narrow window.
import { picture } from "./code-voice-step";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { openSettingsSection } from "./window-open";

export const CODE_SETTINGS_STEP = "MOSS Code's Settings: a window in the middle of the app, no wider than 1024 and no higher than 800; Escape, its cross and a press beside it close it; with a text typed and not kept yet Escape and a press beside it leave it open with the text as it was; its search leaves the pages that hold the words and says when none does; in a window 900 wide it fits with every page";

const ROOT = "[data-code-settings]";
const AREA = `${ROOT} .cl-settings__area`;
const SEARCH = `${ROOT} .cl-settings__nav .cl-settings__search-input`;
const NARROW = { width: 900, height: 700 };

interface Place { left: number; top: number; width: number; height: number; w: number; h: number }

export async function codeSettingsStep(ctx: ExampleCtx): Promise<string> {
  const { cdp } = ctx;
  const done: string[] = [];
  let narrowed: string | undefined;
  /** The document Settings is drawn in, while it is open. */
  const shown = async (): Promise<string | undefined> => {
    for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `document.querySelector('${ROOT}') !== null`).catch(() => false)) === true) return d.session;
    return undefined;
  };
  const open = async (section: string): Promise<string> => {
    await openSettingsSection(ctx, section);
    return until("MOSS Code's Settings", 10_000, shown);
  };
  const closed = (how: string) => until(`Settings closed by ${how}`, 10_000, async () => ((await shown()) === undefined ? true : undefined));
  const place = async (doc: string) => await cdp.evaluate(doc, `(() => { const r = document.querySelector('${ROOT}').getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height, w: innerWidth, h: innerHeight }; })()`) as Place;
  const key = async (doc: string, name: "Escape" | "Backspace") => { for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: name === "Escape" ? 27 : 8 }, doc); };
  /** A press on the darkened app, halfway between Settings and the window's left edge. */
  const beside = async (doc: string) => {
    const p = await place(doc);
    if (p.left < 8) fail(`nothing beside Settings to press: it begins at ${Math.round(p.left)} in a window ${p.w} wide`);
    await cdp.click(doc, p.left / 2, p.top + p.height / 2);
  };
  const pressIn = async (doc: string, what: string, selector: string) => {
    const at = await until(what, 20_000, () => cdp.centerOf(doc, selector));
    await cdp.click(doc, at.x, at.y);
  };
  /** In the window, in its middle, within its two measures. */
  const fits = async (doc: string, where: string): Promise<Place> => {
    const p = await place(doc);
    const off = Math.max(Math.abs(p.left + p.width / 2 - p.w / 2), Math.abs(p.top + p.height / 2 - p.h / 2));
    if (p.width > 1024.5 || p.height > 800.5 || p.left < 0 || p.top < 0 || p.left + p.width > p.w + 0.5 || p.top + p.height > p.h + 0.5 || off > 1.5) fail(`Settings doesn't stand in the middle of ${where}: ${JSON.stringify(p)}`);
    return p;
  };
  const typed = async (doc: string) => String(await cdp.evaluate(doc, `document.querySelector('${AREA}')?.value ?? '(no text box)'`));
  const pages = async (doc: string) => await cdp.evaluate(doc, `[...document.querySelectorAll('${ROOT} .cl-settings__section')].map((b) => b.dataset.section)`) as string[];

  try {
    await toSessionTab(ctx);
    let doc = await open("Appearance");
    const p = await fits(doc, "the window");
    await picture(ctx, "settings-window");
    await key(doc, "Escape");
    await closed("Escape");
    doc = await open("Appearance");
    await beside(doc);
    await closed("a press beside it");
    doc = await open("Appearance");
    await pressIn(doc, "Settings' cross", `${ROOT} .cl-settings__close`);
    await closed("its cross");
    done.push(`Settings stood ${Math.round(p.width)} x ${Math.round(p.height)} in the middle of a window of ${p.w} x ${p.h}; Escape, a press beside it and its cross each closed it`);

    // A text that isn't kept yet. It is never kept here: the box is put back before the end.
    const text = "Answer in short sentences.\nAsk before you add a dependency.";
    doc = await open("Coding agent");
    await until("the instructions' text box", 20_000, async () => ((await cdp.evaluate(doc, `document.querySelector('${AREA}') !== null`)) === true ? true : undefined));
    const was = await typed(doc);
    await pressIn(doc, "the instructions' text box", AREA);
    await cdp.evaluate(doc, `document.querySelector('${AREA}').select()`);
    await cdp.send("Input.insertText", { text }, doc);
    await until("the text typed", 10_000, async () => ((await typed(doc)) === text ? true : undefined), async () => `the box holds ${JSON.stringify(await typed(doc))}`);
    for (const [how, press] of [["Escape", () => key(doc, "Escape")], ["a press beside Settings", () => beside(doc)]] as const) {
      await press();
      await sleep(1_000);
      if ((await shown()) === undefined) fail(`${how} closed Settings over a text that wasn't kept`);
      if ((await typed(doc)) !== text) fail(`${how} changed the text that wasn't kept: ${JSON.stringify(await typed(doc))}`);
      if ((await cdp.evaluate(doc, `document.activeElement === document.querySelector('${AREA}')`)) !== true) fail(`after ${how} the text doesn't have the focus`);
    }
    await cdp.evaluate(doc, `document.querySelector('${AREA}').select()`);
    if (was === "") await key(doc, "Backspace");
    else await cdp.send("Input.insertText", { text: was }, doc);
    await until("the box as it was", 10_000, async () => ((await typed(doc)) === was ? true : undefined));
    await key(doc, "Escape");
    await closed("Escape once nothing waits to be kept");
    done.push("with a text typed and not kept, Escape and a press beside it left Settings open, the text whole and the cursor in it; with the box as it was, Escape closed it");

    doc = await open("Appearance");
    const all = await pages(doc);
    await pressIn(doc, "Settings' search", SEARCH);
    await cdp.send("Input.insertText", { text: "Text size" }, doc);
    await until("the search's one page", 10_000, async () => { const now = await pages(doc); return now.includes("appearance") && !now.includes("account") && now.length < all.length ? true : undefined; }, async () => `it lists ${(await pages(doc)).join(", ")}`);
    await cdp.evaluate(doc, `document.querySelector('${SEARCH}').select()`);
    await cdp.send("Input.insertText", { text: "qzxqzx" }, doc);
    await until("what the search says when nothing matches", 10_000, async () => ((await pages(doc)).length === 0 && (await cdp.evaluate(doc, `(document.querySelector('${ROOT} .cl-settings__nav .cl-settings__note')?.textContent ?? '') !== ''`)) === true ? true : undefined));
    await cdp.evaluate(doc, `document.querySelector('${SEARCH}').select()`);
    await key(doc, "Backspace");
    await until("every page listed again", 10_000, async () => ((await pages(doc)).length === all.length ? true : undefined));
    await key(doc, "Escape");
    await closed("Escape after a search");
    done.push(`its search left Appearance for "Text size", said that nothing matches, and listed all ${all.length} pages again once it was empty`);

    // A narrow window: every page, with nothing cut off at its side.
    const root = (await cdp.documents()).find((d) => d.url === "moss-core://app/")?.session ?? fail("the window's own document isn't there");
    narrowed = root;
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...NARROW, deviceScaleFactor: 1, mobile: false }, root);
    doc = await open("Appearance");
    await until("the window 900 wide", 10_000, async () => { const q = await place(doc); return q.w === NARROW.width && q.h <= NARROW.height ? true : undefined; }, async () => JSON.stringify(await place(doc)));
    const small = await fits(doc, "a window 900 wide");
    const cut: string[] = [];
    for (const id of all) {
      await pressIn(doc, `the page ${id}`, `${ROOT} .cl-settings__section[data-section="${id}"]`);
      await until(`the page ${id}, open`, 10_000, async () => ((await cdp.evaluate(doc, `document.querySelector('${ROOT} .cl-settings__section[aria-selected="true"]')?.dataset.section`)) === id ? true : undefined));
      await sleep(700);
      const over = Number(await cdp.evaluate(doc, `(() => { const e = document.querySelector('${ROOT} .cl-settings__page'); return e.scrollWidth - e.clientWidth; })()`));
      if (over > 1) cut.push(`${id} by ${over}`);
      if (id === "levels" || id === "tools" || id === "appearance") await picture(ctx, `settings-900-${id}`);
    }
    if (cut.length > 0) fail(`in a window 900 wide these pages are wider than their room: ${cut.join(", ")}`);
    await key(doc, "Escape");
    await closed("Escape in the narrow window");
    done.push(`in a window 900 wide it stood ${Math.round(small.width)} x ${Math.round(small.height)} in the middle, each of its ${all.length} pages within its room`);
    return done.join("; ");
  } catch (err) {
    await picture(ctx, "settings-failed");
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    if (narrowed !== undefined) await cdp.send("Emulation.clearDeviceMetricsOverride", {}, narrowed).catch(() => undefined);
    const doc = await shown().catch(() => undefined);
    if (doc !== undefined) await cdp.evaluate(doc, `document.querySelector('${ROOT} .cl-settings__close')?.click()`).catch(() => undefined);
  }
}
