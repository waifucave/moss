// MOSS Code's text size (Settings, Appearance), in a real window of the app: the choice reaches the window's page and every frame in it at once (the
// shell, its parts, a card's sealed frame), a card's button is pressed and counts at each size, nothing scrolls sideways in a window 1024 wide, the
// island keeps its size, a choice made elsewhere (a phone, the `moss` command) arrives the same way, and the app opened again is drawn at it.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { TEXT_FACTORS, TEXT_SIZE_KEY, TEXT_SIZE_PLUGIN, type TextSize } from "../../apps/desktop/src/main/text-size";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { openSettingsSection } from "./window-open";

export const TEXT_SIZE_STEP = "MOSS Code's text size: Large and Small, chosen in Settings, draw the window's page and every frame in it, a card's sealed frame too, larger or smaller at once, and Default as before; a card is pressed and counts at each size; nothing scrolls sideways in a window 1024 wide; a choice made elsewhere arrives the same way, and the app opened again keeps it";

const ROOT_URL = "moss-core://app/";
const SETTINGS = "[data-code-settings]";
const SEGMENT = (size: TextSize): string => `${SETTINGS} [role=radiogroup][aria-label="Text size"] [data-value="${size}"]`;
const NARROW = { width: 1024, height: 720 };

interface Card { id: string; kind: string; session?: string }
interface Drawn { card: boolean; url: string; ratio: number; width: number; over: number; shown: boolean }

// Button count alone cannot show that the menu closed: its three ready buttons also meet a minimum of two.
export function textButtonsReady(seen: string[], open: boolean, expanded: unknown): boolean {
  return expanded === String(open) && seen.length >= (open ? 3 : 2) && seen.every((x) => x.endsWith(": yes"));
}

export async function textSizeStep(ctx: ExampleCtx): Promise<string> {
  const { rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined, sized: string | undefined;
  const near = (a: number, b: number, by: number): boolean => Math.abs(a - b) <= by;
  const root = async (): Promise<string> => (await ctx.cdp.documents()).find((d) => d.url === ROOT_URL)?.session ?? fail("the window's own document isn't there");
  /** The documents of the main window: its page and every frame in it. */
  const inWindow = async (cardId?: string): Promise<Drawn[]> => {
    const top = await root();
    const under = (s: string | undefined): boolean => { for (let at = s, n = 0; at !== undefined && n < 16; at = ctx.cdp.frames.get(at)?.parent, n++) if (at === top) return true; return false; };
    const all = await Promise.all((await ctx.cdp.documents()).filter((d) => under(d.session)).map(async (d) => {
      const v = await ctx.cdp.evaluate(d.session, "JSON.stringify([devicePixelRatio, innerWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth, innerWidth > 0 && innerHeight > 0])").catch(() => undefined);
      if (typeof v !== "string") return undefined;
      const [ratio, width, over, shown] = JSON.parse(v) as [number, number, number, boolean];
      const card = cardId !== undefined && d.url.startsWith(`moss-sealed://card/${encodeURIComponent(cardId)}/button`);
      return { card, url: d.url.replace(/[?#].*/, "").replace(/(moss-sealed:\/\/card\/)[^/]*/, "$1…"), ratio, width, over, shown };
    }));
    return all.filter((d): d is Drawn => d !== undefined && d.shown);
  };
  const said = (list: Drawn[]): string => list.map((d) => `${d.url.slice(0, 60)} ${d.ratio.toFixed(3)} ${d.width}`).join(" | ");
  const own = await inWindow();
  const page = own.find((d) => d.url === ROOT_URL) ?? fail("the window's page says nothing of itself");
  if (own.length < 2) fail(`the window has no frame but its own page: ${said(own)}`);
  if (own.some((d) => !near(d.ratio, page.ratio, 0.001))) fail(`at Default the frames aren't all drawn alike: ${said(own)}`);
  const islands = async (): Promise<string> => {
    const from = ctx.islandCdp ?? ctx.cdp;
    const seen = await Promise.all((await from.documents()).filter((d) => d.url.startsWith(`${ROOT_URL}?surface=`)).map(async (d) => `${d.url} ${String(await from.evaluate(d.session, "devicePixelRatio.toFixed(3)").catch(() => "?"))}`));
    return seen.sort().join(" | ");
  };
  const islandWas = await islands();

  /** How far a choice came: what Settings shows as chosen, what the engine holds, and what the app says it took. */
  const whereItIs = async (): Promise<string> => {
    const shown = await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, `(() => { const g = document.querySelector('${SETTINGS} [role=radiogroup][aria-label="Text size"]'); return g === null ? '' : (g.querySelector('[aria-checked=true]')?.dataset.value ?? 'none') + ' ' + (g.parentElement?.querySelector('[role=alert]')?.textContent ?? ''); })()`).catch(() => "")));
    const held = await ctx.rpc.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: TEXT_SIZE_PLUGIN }).then((r) => String(r.settings.find((s) => s.key === TEXT_SIZE_KEY)?.value), (e: unknown) => String(e).slice(0, 120));
    return `Settings shows ${JSON.stringify(shown.filter((x) => x !== "").join())}, the engine holds ${held}, the app said ${JSON.stringify(ctx.appLog().split("\n").filter((l) => l.includes("the text size is")).slice(-2).join(" ~ ").slice(-160))}`;
  };

  /** The window's page and every frame of it, drawn at `size`; the page has as many of its own pixels fewer or more. */
  const drawnAt = async (size: TextSize, how: string, cardId?: string): Promise<Drawn[]> => {
    const factor = TEXT_FACTORS[size], width = page.width;
    let last: Drawn[] = [];
    return until(`the window and every frame in it drawn at ${size}, ${how}`, 15_000, async () => {
      last = await inWindow(cardId);
      const top = last.find((d) => d.url === ROOT_URL);
      return top !== undefined && last.length > 1 && (cardId === undefined || last.some((d) => d.card)) && last.every((d) => near(d.ratio, page.ratio * factor, 0.01)) && near(top.width, width / factor, 2) ? last : undefined;
    }, async () => `wanted ${(page.ratio * factor).toFixed(3)} and ${Math.round(width / factor)} wide; ${await whereItIs()}; ${said(last)}`);
  };
  /** Where a press lands: DevTools' points may be the window's or the page's own pixels, which a larger text tells apart. Measured, not guessed. */
  let press = 1;
  const measurePress = async (): Promise<void> => {
    // The window's own part: the pill and the island are parts too, and lower than the point.
    let doc: string | undefined;
    for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, "document.querySelector('.cl-window') !== null").catch(() => false)) === true) doc = d.session;
    if (doc === undefined) return fail("the window has no part to press in");
    const at = doc;
    await ctx.cdp.evaluate(at, "(() => { window.__at = undefined; addEventListener('mousemove', (e) => { window.__at = e.clientX; }, { capture: true, once: true }); return true; })()");
    press = 1;
    await until("a move of the pointer in the window", 10_000, async () => {
      await ctx.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 200, y: 200 }, at);
      await sleep(150);
      const x = await ctx.cdp.evaluate(at, "window.__at ?? null");
      if (typeof x !== "number" || x <= 0) return undefined;
      press = 200 / x;
      return true;
    });
  };
  const click = (doc: string, x: number, y: number) => ctx.cdp.click(doc, x * press, y * press);
  const choose = async (size: TextSize): Promise<void> => {
    // Pressed only where a person would see it: a card that waits over Settings takes the press, and is named here instead.
    let over = "it isn't drawn";
    const at = await until(`Text size's ${size} in sight`, 20_000, async () => {
      for (const d of await treeDocs(ctx.cdp)) {
        const c = await ctx.cdp.centerOf(d.session, SEGMENT(size)).catch(() => undefined);
        if (c === undefined) continue;
        const top = await ctx.cdp.evaluate(d.session, `(() => { const e = document.elementFromPoint(${c.x}, ${c.y}); return e?.closest('${SEGMENT(size)}') ? '' : (e?.closest('[data-settings-cards]') ? 'the cards that wait over Settings: ' : '') + (e ? e.tagName + '.' + e.className : 'nothing'); })()`).catch(() => "unread");
        if (top === "") return { doc: d.session, ...c };
        over = String(top);
      }
      return undefined;
    }, async () => `at its place: ${over}`);
    await click(at.doc, at.x, at.y);
  };
  const closeSettings = async (): Promise<void> => {
    for (const d of await treeDocs(ctx.cdp)) await ctx.cdp.evaluate(d.session, `document.querySelector('${SETTINGS} .cl-settings__close')?.click()`).catch(() => undefined);
    await sleep(500);
  };
  /** Chosen elsewhere: written to the engine as a phone and the `moss` command write it. */
  const setElsewhere = async (size: TextSize | null): Promise<void> => {
    const r = await ctx.rpc.request<{ applied: boolean }>("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: size });
    if (r.applied !== true) fail(`the engine didn't take the text size ${size}`);
  };
  /** The agent asks for one command; its card's own button is pressed in its sealed frame, and the command has run. */
  const cardPressed = async (size: TextSize): Promise<void> => {
    const file = `at-${size}.txt`;
    await ctx.rpc.request("session.send", { id: session, message: { text: `ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: `touch ${file}`, description: `Keep a note at ${size}` } }])}`, clientMessageId: randomUUID() } }, 30_000);
    const card = await until(`the card at ${size}`, 90_000, async () => (await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.session === session));
    // Measure the current card in the same window snapshot as its zoom (run 52392694065).
    await drawnAt(size, "its card's sealed frames among them", card.id);
    // Each sealed button says itself that it shows whole and takes a press (its page's own reading, the one a press is held to), the menu's too.
    const ready = async (what: string, open: boolean): Promise<void> => {
      let seen: string[] = [], expanded: unknown;
      await until(`${what} at ${size}, each ready for a press`, 15_000, async () => {
        const all = await Promise.all((await ctx.cdp.documents()).filter((d) => d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/button`)).map(async (d) =>
          String(await ctx.cdp.evaluate(d.session, "innerWidth === 0 ? '' : (document.querySelector('.seal-button')?.innerText ?? '?').trim() + ': ' + document.body.dataset.ready").catch(() => ""))));
        seen = all.filter((x) => x !== "");
        expanded = undefined;
        for (const d of await treeDocs(ctx.cdp)) {
          expanded = await ctx.cdp.evaluate(d.session, "document.querySelector('.cl-answer-split__arrow')?.getAttribute('aria-expanded')").catch(() => undefined);
          if (typeof expanded === "string") break;
        }
        return textButtonsReady(seen, open, expanded) ? true : undefined;
      }, async () => `expanded=${expanded}, ${seen.join(", ")}`);
    };
    const arrow = async (): Promise<void> => {
      for (const d of await treeDocs(ctx.cdp)) { const c = await ctx.cdp.centerOf(d.session, ".cl-answer-split__arrow").catch(() => undefined); if (c !== undefined) return click(d.session, c.x, c.y); }
      fail(`the card at ${size} has no arrow beside its answer`);
    };
    await ready("the card's buttons", false);
    await arrow();
    await ready("the card's buttons and its menu's", true);
    await arrow();
    await ready("the card's buttons, the menu closed", false);
    let last: { x: number; y: number } | undefined;
    const at = await until("its button, at rest", 30_000, async () => {
      for (const d of await ctx.cdp.documents()) {
        if (!d.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`) || d.url.includes("/own?")) continue; // (never the app's own card window)
        const c = await ctx.cdp.centerOf(d.session, ".seal-button", "Allow once").catch(() => undefined);
        if (c === undefined) continue;
        const rests = last?.x === c.x && last.y === c.y;
        last = c;
        return rests ? { doc: d.session, ...c } : undefined;
      }
      return undefined;
    });
    // As a person does: the pointer rests on the button, which has been in sight for a while.
    await ctx.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x * press, y: at.y * press }, at.doc);
    await sleep(1_500);
    await click(at.doc, at.x, at.y);
    await until(`the command allowed at ${size}, done`, 60_000, () => (existsSync(join(ctx.userHome, "text-size", file)) ? true : undefined), async () => ctx.appLog().split("\n").filter((l) => /sealed:/.test(l)).slice(-6).join(" ~ "));
    await until("no card left", 20_000, async () => ((await ctx.rpc.request<{ cards: Card[] }>("card.list")).cards.some((c) => c.session === session) ? undefined : true));
  };
  /** A window 1024 wide: no document in it is wider than its place. */
  const nothingSideways = async (size: TextSize): Promise<void> => {
    const at = sized = await root();
    await ctx.cdp.send("Emulation.setDeviceMetricsOverride", { ...NARROW, deviceScaleFactor: page.ratio, mobile: false }, at);
    try {
      const list = await until(`a window ${NARROW.width} wide at ${size}`, 15_000, async () => {
        const now = await inWindow(), top = now.find((d) => d.url === ROOT_URL);
        return top !== undefined && top.width > 0 && top.width !== page.width && top.width <= NARROW.width / TEXT_FACTORS[size] + 2 ? now : undefined;
      }, async () => said(await inWindow()));
      await sleep(800);
      const wide = (await inWindow()).filter((d) => d.over > 1);
      if (wide.length > 0) fail(`in a window ${NARROW.width} wide at ${size} these are wider than their place: ${wide.map((d) => `${d.url} by ${d.over}`).join(", ")}`);
      done.push(`${NARROW.width} wide at ${size} (${list.find((d) => d.url === ROOT_URL)!.width} of the page's own pixels) no frame scrolls sideways`);
    } finally {
      await ctx.cdp.send("Emulation.clearDeviceMetricsOverride", {}, at).catch(() => undefined);
      sized = undefined;
    }
  };

  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    mkdirSync(join(ctx.userHome, "text-size"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/text-size`, model, prompt: "Say hello." }, 30_000)).session;
    await until("the session at rest", 90_000, async () => ((await rpc.request<{ session: { status?: string } }>("session.get", { id: session })).session.status === "idle" ? true : undefined));
    await rpc.request("session.setLevel", { id: session, level: "ask" });
    // A card is answered in the window that is in front: with the window behind, the app shows it on the island and takes no press here.
    if (ctx.setMainFront === undefined) fail("this run has no seam to say the window is in front");
    ctx.setMainFront!(true);
    await toSessionTab(ctx);
    const row = await until("the session's row", 30_000, async () => {
      for (const d of await treeDocs(ctx.cdp)) { const c = await ctx.cdp.centerOf(d.session, `[data-session=${JSON.stringify(session)}]`).catch(() => undefined); if (c !== undefined) return { doc: d.session, ...c }; }
      return undefined;
    });
    await ctx.cdp.click(row.doc, row.x, row.y);

    for (const size of ["large", "small"] as const) {
      await openSettingsSection(ctx, "Appearance");
      await choose(size);
      const list = await drawnAt(size, "once it was chosen in Settings");
      await measurePress();
      done.push(`${size} chosen in Settings drew the window's page and its ${list.length - 1} frames at ${TEXT_FACTORS[size]} at once`);
      await closeSettings();
      await nothingSideways(size);
      await drawnAt(size, "in the window's own width again");
      await cardPressed(size);
      done.push(`a card at ${size} was drawn at it too, and a press on its button counted`);
      if ((await islands()) !== islandWas) fail(`the island changed with the window's text: ${islandWas} then ${await islands()}`);
      await openSettingsSection(ctx, "Appearance").catch(() => undefined);
      await choose("default");
      const back = await drawnAt("default", "once Default was chosen again");
      if (back.some((d) => d.ratio !== page.ratio)) fail(`Default isn't as it was: ${said(back)}`);
      await measurePress();
      await closeSettings();
    }

    await setElsewhere("large");
    await drawnAt("large", "once it was chosen elsewhere");
    done.push("a choice made elsewhere arrived in the open window");
    if (ctx.restartApp !== undefined) {
      await ctx.restartApp();
      await until("the window again", 90_000, async () => ((await treeDocs(ctx.cdp)).length > 0 ? true : undefined));
      await drawnAt("large", "in the app opened again");
      done.push("the app opened again was drawn at Large");
    } else fail("this run's app can't be quit and started again (no restartApp)");
    await setElsewhere(null);
    await drawnAt("default", "with no choice kept");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    ctx.setMainFront?.(false);
    if (sized !== undefined) await ctx.cdp.send("Emulation.clearDeviceMetricsOverride", {}, sized).catch(() => undefined);
    await setElsewhere(null).catch(() => undefined);
    await closeSettings().catch(() => undefined);
    for (const c of await ctx.rpc.request<{ cards: Card[] }>("card.list").then((r) => r.cards, () => [])) if (c.session === session && session !== undefined) await ctx.denyCard(c.id).catch(() => undefined);
  }
}
