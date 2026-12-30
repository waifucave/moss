// The figure on the screen (the `host` unit): the background host's own floating window, opened by its switch whichever of the engine's parts
// woke first, moved by a real press, asked for its menu, and still while nobody can see it. run.ts drives the processes; what the host saw and
// did is read from its log and its page. The window is drawn for real but invisible (macOS, Windows) or offscreen (Linux), as every host of a run.
import { randomUUID } from "node:crypto";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import type { FakeRequest } from "./fake-anthropic";

export const CHARACTER_SCREEN_STEP = "the figure on the screen: none while it is off; switched on, the background host opens its floating window, which never takes the keyboard; a press on the figure drags it along the screen's lower edge, a right press opens its menu, where a size is picked; it stands still while the computer sleeps; after a restart of the engine and the host it stands there again with nothing else asked for; MOSS Code quit from its own menu, with no other window of MOSS, takes it along, and switched off its window is gone; a bot with a character of its own is told of it, and the expression it chooses is seen on it, with no card";

const REF = "moss/character#on-screen";
const page = (cdp: Cdp) => [...cdp.frames.values()].find((f) => f.type === "page" && f.url.startsWith("moss-core://app/?surface=on-screen"));

export async function characterScreenStep(o: {
  c(): Promise<MossClient>;
  hostLog(): string;
  hostCdp(): Promise<Cdp>;
  /** A line of the host's screen seam. */
  play(command: string): Promise<void>;
  /** The engine and the host, ended and started again. */
  again(): Promise<void>;
  /** The run's own connection closed and MOSS Code started; what it gives back quits it by its own menu's path, and the run is connected again
   *  once `gone` came. */
  code(): Promise<(gone: () => Promise<unknown>) => Promise<void>>;
  /** The default bot, with a model that answers: its id and its own conversation. */
  bot(): Promise<{ id: string; mainSession: string }>;
  /** The requests the model had so far. */
  asked(): readonly FakeRequest[];
  until<T>(what: string, ms: number, fn: () => Promise<T | undefined> | T | undefined, every?: number): Promise<T>;
  fail(why: string): never;
}): Promise<string> {
  const { until, fail } = o;
  const said = (re: RegExp, from = 0): number => (o.hostLog().slice(from).match(re) ?? []).length;
  const opened = /surface: moss\/character#on-screen opened/g, closed = /surface: moss\/character#on-screen closed/g;
  // An engine that has just started may say "try again in a moment": asked again, as MOSS does.
  const set = (on: boolean) => until(`the switch turned ${on ? "on" : "off"}`, 30_000, async () => {
    try { await (await o.c()).request("plugin.settings.set", { id: "moss/character", key: "onScreen", value: on, ...(on ? { byHand: true } : {}) }); return true; } catch (e) { if (/try again in a moment/.test(String((e as Error).message))) return undefined; throw e; }
  }, 500);

  if (said(opened) > 0) fail(`the host opened ${REF} while it was off`);
  await set(true);
  await until("the figure's window, opened by its switch", 60_000, () => (said(opened) > 0 ? true : undefined), 300);
  let cdp = await o.hostCdp();
  /** The figure's part: the document it is drawn in, and how it stands there. */
  const part = async (): Promise<{ session: string; running: boolean; shaped: boolean; x: number; y: number; w: number; h: number; focus: boolean } | undefined> => {
    for (const d of await cdp.documents()) {
      const v = await cdp.evaluate(d.session, `(() => { const e = document.querySelector(".cl-figure-screen__hold"), f = document.querySelector(".cl-figure [data-state=ready]"); if (!e || !f) return ""; const r = e.getBoundingClientRect();
        return JSON.stringify({ running: f.hasAttribute("data-running"), shaped: document.querySelector(".cl-figure-screen[data-shaped]") !== null, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), w: innerWidth, h: innerHeight, focus: document.hasFocus() }); })()`).catch(() => "");
      if (typeof v === "string" && v !== "") return { session: d.session, ...(JSON.parse(v) as Omit<NonNullable<Awaited<ReturnType<typeof part>>>, "session">) };
    }
    return undefined;
  };
  // Drawn, and its shape known: before that its window lets every press through, as nobody could press on it.
  const drawn = await until("the figure drawn and moving, its shape known", 120_000, async () => { const p = await part(); return p?.running === true && p.shaped ? p : undefined; }, 500);
  await until("its window's own page", 20_000, () => page(cdp), 200);
  /** A press goes into the part's own document, as every step's does, and what the part itself heard is kept to be read. */
  const mouse = (at: { session: string }, type: string, x: number, y: number, button: "left" | "right" | "none", buttons: number) => cdp.send("Input.dispatchMouseEvent", { type, x, y, button, buttons, ...(type === "mouseMoved" ? {} : { clickCount: 1 }) }, at.session);
  const listen = (at: { session: string }) => cdp.evaluate(at.session, `(() => { window.__heard = []; for (const t of ["pointerdown", "contextmenu"]) addEventListener(t, (e) => window.__heard.push(t + " " + e.button + " on " + (e.target.className || e.target.tagName) + (e.isTrusted ? "" : " (made up)")), true); return true; })()`);
  const heard = async (at: { session: string }): Promise<string> => `the part heard: ${String(await cdp.evaluate(at.session, "(window.__heard ?? []).join(', ') || 'nothing'").catch(() => "it is gone"))}`;

  /** What the host reads of the window itself. */
  const reads = async (): Promise<string> => { const at = o.hostLog().length; await o.play(`surface-focus ${REF}`); return /surface: the test seam reads a window: ([^\n]*)/.exec(o.hostLog().slice(at))?.[1] ?? "nothing"; };
  await listen(drawn);
  // It opened once, and nothing the engine told since made it go and come back.
  if (said(opened) !== 1 || said(closed) !== 0) fail(`its window opened ${said(opened)} times and closed ${said(closed)} times for one switch`);

  // The person's drag, by the press and the moves the host itself saw.
  let from = o.hostLog().length;
  await mouse(drawn, "mouseMoved", drawn.x, drawn.y, "none", 0);
  await mouse(drawn, "mousePressed", drawn.x, drawn.y, "left", 1);
  await until("the part's word that the press moves it", 10_000, () => (/surface: a request move/.test(o.hostLog().slice(from)) ? true : undefined), 100).catch(async (e: unknown) => fail(`${e instanceof Error ? e.message : String(e)}; ${await heard(drawn)}`));
  for (let i = 1; i <= 6; i++) await mouse(drawn, "mouseMoved", drawn.x - i * 8, drawn.y - i * 4, "left", 1);
  await mouse(drawn, "mouseReleased", drawn.x - 48, drawn.y - 24, "left", 0);
  const drag = await until("the end of the drag", 10_000, () => /window: moved by its title area, from \((-?\d+), (-?\d+)\) to \((-?\d+), (-?\d+)\)/.exec(o.hostLog().slice(from)) ?? undefined, 200);
  const [x0, y0, x1, y1] = drag.slice(1).map(Number) as [number, number, number, number];
  if (x1 >= x0 || y1 !== y0) fail(`the drag to the left took it from (${x0}, ${y0}) to (${x1}, ${y1}): it slides along the lower edge`);
  // By the window itself and the host: a press sent over DevTools makes its page say it has the focus, whatever the window has.
  const keys = await reads();
  if (!/can take the keyboard no, has it no/.test(keys)) fail(`the press gave its window the keyboard, or it can take it (${keys})`);
  const pageSays = `${drawn.focus ? "yes" : "no"} before the press, ${(await part())?.focus === true ? "yes" : "no"} after`;

  // Its menu; the size picked there (the run's stand-in for the native menu answers with the largest).
  from = o.hostLog().length;
  const right = (await part()) ?? fail("the figure went after the drag");
  await mouse(right, "mouseMoved", right.x, right.y, "none", 0);
  await mouse(right, "mousePressed", right.x, right.y, "right", 2);
  await mouse(right, "mouseReleased", right.x, right.y, "right", 0);
  const items = await until("its menu", 10_000, () => /menu: (\d+) item\(s\)/.exec(o.hostLog().slice(from))?.[1], 100).catch(async (e: unknown) => fail(`${e instanceof Error ? e.message : String(e)}; ${await heard(right)}`));
  const larger = await until("its window larger, as picked", 15_000, async () => { const p = await part(); return p !== undefined && p.h > right.h * 1.3 ? p : undefined; }, 300);

  // Nobody sees it: it doesn't move. Somebody does again: it goes on.
  await o.play("suspend");
  await until("it standing still while the computer sleeps", 15_000, async () => ((await part())?.running === false ? true : undefined), 200);
  await o.play("resume");
  await until("it moving again", 15_000, async () => ((await part())?.running === true ? true : undefined), 200);

  // The engine and the host start again: the switch alone brings it back, with no part of the plugin's own half asked for anything.
  cdp.close();
  await o.again();
  await until("the figure's window after a restart", 90_000, () => (said(opened) > 0 ? true : undefined), 300);
  cdp = await o.hostCdp();
  await until("the figure drawn after a restart", 120_000, part, 500);
  // MOSS Code alone, then quit as the person does: the figure goes with it, though the engine and the host keep working.
  // (Its window is only hidden then: the host holds it back, and shows it again with the next app.)
  const quit = await o.code();
  await until("the figure with MOSS Code's window alone", 30_000, async () => (/held back no/.test(await reads()) ? true : undefined), 500);
  await quit(() => until("the figure gone once MOSS Code was quit", 20_000, async () => (/shown no, held back yes/.test(await reads()) ? true : undefined), 500));
  await until("the figure back with MOSS", 60_000, async () => (/held back no/.test(await reads()) ? true : undefined), 500);
  await set(false);
  await until("its window gone once it is off", 20_000, () => (said(opened) > said(closed) ? undefined : true), 200);
  // A bot's own character: the bot is told of its body and has its movements at hand, and what it chose to show is seen on the screen, though the
  // person lets the avatar follow no bots.
  const c = await o.c(), bot = await o.bot(), figure = "pack:moss/alpha-figure#alpha-vrm";
  const own = (key: string, value: unknown) => c.request("plugin.settings.set", { id: "moss/character", key, value, bot: bot.id, byHand: true });
  await c.request("plugin.settings.set", { id: "moss/character", key: "followBots", value: false });
  await own("botFigure", figure);
  await own("botOnScreen", true);
  const seen = async (js: string): Promise<string | undefined> => {
    for (const d of await cdp.documents()) { const v = await cdp.evaluate(d.session, js).catch(() => undefined); if (typeof v === "string" && v !== "") return v; }
    return undefined;
  };
  await until("the bot's own character drawn on the screen", 120_000, () => seen(`document.querySelector(".cl-figure-screen .clvr-avatar[data-state=ready]") === null ? "" : "drawn"`), 500);
  await until("what it can do, kept for the bot", 30_000, async () => {
    const { settings } = await c.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: "moss/character", bot: bot.id });
    return String(settings.find((v) => v.key === "botFigureHas")?.value ?? "").includes('surprised') ? true : undefined;
  }, 500);
  const before = o.asked().length;
  await c.request("session.send", { id: bot.mainSession, message: { text: 'ACCEPTANCE-CALL set_expression {"name":"surprised"}', clientMessageId: randomUUID() } }, 30_000);
  const wears = await until("the expression the bot chose, on its character", 60_000, async () => {
    const card = (await c.request<{ cards: { kind: string; tool?: string }[] }>("card.list", {})).cards[0];
    if (card !== undefined) fail(`a card asks before the bot may use its own face (${JSON.stringify(card).slice(0, 300)})`);
    const v = await seen(`document.querySelector(".cl-figure-screen .clvr-avatar")?.getAttribute("data-expression") ?? ""`);
    return v === "surprised" ? v : undefined;
  }, 200);
  const turn = o.asked().slice(before).filter((r) => r.tools.some((t) => t.endsWith("figure__set_expression")));
  const first = turn[0] ?? fail("the bot was not offered the movements of its own character");
  if (((first.body as { tools?: { name?: string; defer_loading?: boolean }[] }).tools ?? []).some((t) => t.name?.endsWith("figure__set_expression") === true && t.defer_loading === true)) fail("its character's movements were not loaded for the bot");
  if (!/Expressions: [^\n]*surprised/.test(first.news ?? "")) fail(`the bot was not told what its character can do: ${(first.news ?? "").slice(0, 300)}`);
  cdp.close();
  return `its window opened by its switch (${drawn.w}x${drawn.h}, the keyboard after the press: ${keys}; its page says focused: ${pageSays}), dragged from (${x0}, ${y0}) to (${x1}, ${y1}), its menu of ${items} items, ${larger.w}x${larger.h} after the size picked, still while asleep; there again after a restart, gone with MOSS Code's Quit, gone when off; a bot told of its own character showed "${wears}" on it by its own call, with no card`;
}
