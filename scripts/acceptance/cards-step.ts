// The card-placing row: a third-party plugin with `approvals` places the approval card a call to its own tool raised (in a
// code session of the user's: a plugin's own cards are its own tools' cards, the owner's ruling of 2026-11-17) in a page of
// its own (not the conversation, not the island) with the SDK's card kit, and the run presses Approve there, in that frame,
// for real (a trusted click, which the main process sees as the person's): the tool runs. A second plugin that holds
// `approvals` too, but has no claim on that card (none of its tools was called), is not told of it: it is mounted the whole
// time (its badge says so, and says its own card list was answered), and it never lists it. With the first plugin's page out of the window, the card's buttons
// are drawn by what else shows them (the island; the app's own fallback card when nothing visible does), and one of
// those is pressed: the tool runs again.
//
// Two fixtures (scripts/acceptance/fixtures/acceptance-cards-a, -b), each installed from its folder on the Plugins page.
import { ownTurnCompleted } from "./turn-end";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { clickTree, escape, fail, installFromPage, leave, SIDEBAR_ITEMS, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { clickShown, openSettingsSection } from "./window-open";
import { mainWindowRead } from "./window-read";

export const CARDS_STEP = "a third-party plugin with `approvals` places the card its own tool's call raised in a code session in a page of its own and the run presses Approve in that frame (the tool runs); a second plugin with `approvals` and no claim on that card is mounted, lists its cards, and is never told of it; with the page out of the window the card is still pressable (the island's buttons or the app's fallback card)";

const FIXTURES = resolve(import.meta.dir, "fixtures");
const A = "acceptance-cards-a";
const B = "acceptance-cards-b";
const sealedUrl = (id: string) => `moss-sealed://card/${encodeURIComponent(id)}/`;

type Ev = Record<string, unknown> & { type?: string; seq?: number };
interface Card { id: string; kind: string; change?: string; session?: string; pluginId?: string }

export async function cardsStep(ctx: ExampleCtx): Promise<string> {
  try {
    return await run(ctx);
  } finally {
    ctx.setMainFront?.(false);
    await escape(ctx.cdp).catch(() => undefined);
    await leave(ctx, A);
    await leave(ctx, B);
  }
}

async function run(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const docsOf = async (id: string) => (await cdp.documents()).filter((d) => d.url.startsWith(`moss-plugin://${id}/`));
  /** What one data attribute of the first matching element of a plugin's documents says, or undefined when none is drawn. */
  const attr = async (id: string, selector: string, name: string): Promise<string | undefined> => {
    for (const d of await docsOf(id)) {
      const v = await cdp.evaluate(d.session, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? (e.getAttribute(${JSON.stringify(name)}) ?? '') : null; })()`).catch(() => null);
      if (typeof v === "string") return v;
    }
    return undefined;
  };
  const cardsNow = async () => (await rpc.request<{ cards: Card[] }>("card.list")).cards;
  const send = (session: string, text: string) => rpc.request<{ seq: number }>("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const history = async (session: string) => (await rpc.request<{ events: Ev[] }>("session.history", { id: session, limit: 200 }).catch(() => ({ events: [] as Ev[] }))).events;
  // The turn the message sent at `seq` started (turn-end.ts), not another of the bot's that ended meanwhile.
  const completedAfter = async (session: string, seq: number) => ownTurnCompleted(await history(session), seq) !== undefined;

  // 1. Both installed the user's way, each OK card pressed.
  await installFromPage(ctx, join(FIXTURES, A), A);
  await installFromPage(ctx, join(FIXTURES, B), B);
  // The user's code session, started after both OKs (a code session's tools are the ones there when it starts), on the model
  // the run's key drives (Alpha's): A's tool is one of its tools.
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) fail("computer.list lists no computer");
  const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model;
  if (model === undefined) fail("Alpha has no model to give the user's code session");
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(ctx.userHome, "cards-work"), { recursive: true });
  const session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/cards-work`, model }, 60_000)).session;
  // B's badge sits in the sidebar the whole time: mounted, and its own card list answered by the core (not refused).
  await until("B's badge, its card list answered", 60_000, async () => {
    const [mounted, listed] = [await attr(B, '[data-cards-b="badge"]', "data-mounted"), await attr(B, '[data-cards-b="badge"]', "data-listed")];
    return mounted === "yes" && listed === "answered" ? true : undefined;
  }, async () => `B says mounted=${await attr(B, '[data-cards-b="badge"]', "data-mounted")} listed=${await attr(B, '[data-cards-b="badge"]', "data-listed")}`);
  done.push("both installed from their folders and OK'd; B's badge mounted and its card list answered");

  // 2. A's page open, then a turn of the code session that calls A's tool: the card is raised for that session, A's own (its
  // tool's call), and A's page is told of it.
  await clickTree(cdp, "A's sidebar entry", SIDEBAR_ITEMS, "Acceptance cards A");
  await until("A's page", 30_000, async () => ((await attr(A, '[data-cards-a="main"]', "data-ids")) !== undefined ? true : undefined));
  const first = await send(session, "ACCEPTANCE-CALL ask_card {}");
  // A turn may open with a provider card (a change); it is pressed where it is drawn, and this waits for the tool's own.
  let tool: Card | undefined;
  const settled = new Set<string>();
  await until("the tool card for the code session's call to A's tool", 90_000, async () => {
    for (const c of await cardsNow()) {
      if (c.session !== session) continue;
      if (c.kind === "tool") { tool = c; return true; }
      if (!settled.has(c.id)) { settled.add(c.id); await ctx.pressCard(`the code session's ${c.kind}${c.change !== undefined ? ` (${c.change})` : ""} card`, (x) => x.id === c.id); }
    }
    return undefined;
  });
  const card = tool!;
  const placed = await until("A's page to place the card (data-placed)", 30_000, async () => ((await attr(A, '[data-cards-a="main"]', "data-placed")) === card.id ? true : undefined),
    async () => `A's page says placed=${await attr(A, '[data-cards-a="main"]', "data-placed")} ids=${await attr(A, '[data-cards-a="main"]', "data-ids")}; A's badge ids=${await attr(A, '[data-cards-a="badge"]', "data-ids")}`);
  void placed;
  const aFrames = await until("A's approve and deny frames", 20_000, async () => {
    for (const d of await docsOf(A)) {
      const n = Number(await cdp.evaluate(d.session, `document.querySelectorAll('iframe[data-moss-sealed]').length`).catch(() => 0));
      if (n >= 2) return n;
    }
    return undefined;
  });
  done.push(`A's page, not the conversation, placed ${card.id} (${aFrames} sealed frames; the card is the code session's call to ${A}'s tool)`);

  // 3. B is told of nothing: sampled for four seconds against the control (A's own badge heard it), by the event and by the list.
  const aBadge = await attr(A, '[data-cards-a="badge"]', "data-ids");
  if (aBadge === undefined || !aBadge.includes(card.id)) fail(`A's own badge (the control) wasn't told of the card: ${JSON.stringify(aBadge)}`);
  for (let i = 0; i < 8; i++) {
    const ids = await attr(B, '[data-cards-b="badge"]', "data-ids");
    const listed = await attr(B, '[data-cards-b="badge"]', "data-listed");
    if (ids === undefined) fail("B's badge went away while the card was pending (the check would prove nothing)");
    if (ids!.includes(card.id)) fail(`B (approvals, no claim on it) was told of the card of A's tool: ${ids}`);
    if (listed !== "answered") fail(`B's own card list was not answered while the card was pending (${listed})`);
    await sleep(500);
  }
  done.push("B (mounted, list answered) was told of no card, by event or by list, while A's badge was");

  // 4. The press, in A's own frame: its iframe's src names the sealed document; the page says when it will take a press.
  // The window is focused for it (the seam: a headless window never is), as a person's click in it makes it: the engine's
  // router (lane RT) takes a press in the window only for a card it placed there (A's page shows no session: its strip).
  ctx.setMainFront?.(true);
  await sleep(500);
  const approveSrc = await attr(A, '[data-cards-a="approve"] iframe', "src");
  if (approveSrc === undefined || approveSrc === "") fail("A's approve frame has no src");
  const sealed = await until("the sealed button document A's frame loaded", 20_000, async () => (await cdp.documents()).find((d) => d.url === approveSrc));
  // The log is two files joined (the app's own output, then the home's app.log), so a position in it moves as the first grows:
  // the card's id is unique, and refusals are counted before and after.
  const refusals = (text: string) => (text.match(/sealed: (?:core refused answer|answer held back|answer refused)[^\n]*/g) ?? []).length;
  const refusedBefore = refusals(ctx.appLog());
  // The frame can be drawn again at any step: each look finds the document by its address anew, and a gone session is "not yet".
  const nowSealed = async () => (await cdp.documents()).find((d) => d.url === approveSrc) ?? sealed;
  const press = await until("the approve button inside A's frame", 30_000, async () => cdp.centerOf((await nowSealed()).session, ".seal-button[data-kind=approve]:not(.quiet):not([data-remember])").catch(() => undefined), async () => "no approve button");
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: press.x, y: press.y, button: "none", buttons: 0 }, (await nowSealed()).session).catch(() => undefined);
  const dumpPress = async (): Promise<string> => {
    const inSealed = await cdp.evaluate((await nowSealed()).session, "JSON.stringify({ready:document.body.dataset.ready??null,vis:document.visibilityState,w:innerWidth,h:innerHeight,btn:(()=>{const b=document.querySelector('.seal-button');if(!b)return null;const r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()})").catch(() => "gone");
    let inA = "no A doc";
    for (const d of await docsOf(A)) {
      const v = await cdp.evaluate(d.session, `JSON.stringify((() => {
        const f = document.querySelector('[data-cards-a="approve"] iframe');
        if (!f) return { none: true, vis: document.visibilityState, url: location.href };
        const r = f.getBoundingClientRect();
        const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        const chain = []; for (let e = f; e && chain.length < 12; e = e.parentElement) { const c = getComputedStyle(e); chain.push([e.tagName, c.opacity, c.filter, c.transform, c.overflow, c.visibility].join('|')); }
        return { vis: document.visibilityState, state: f.getAttribute('data-moss-sealed-state'), style: f.getAttribute('style'), rect: [r.x, r.y, r.width, r.height], win: [innerWidth, innerHeight], atPoint: at ? at.tagName + (at === f ? ' (the frame)' : ' (not the frame)') : null, chain };
      })())`).catch(() => "gone");
      inA = `${d.url.slice(0, 60)} ${String(v)}`;
    }
    // The window the frame is drawn in, both its page's view and Electron's (window-read.ts): try 30's step 58 read "not visible" with
    // no word on whether the main window was drawing at all.
    return `sealed doc: ${String(inSealed)}; A's doc: ${inA}; ${await mainWindowRead(cdp, { appLog: ctx.appLog, ...(ctx.readWindow !== undefined ? { ask: ctx.readWindow } : {}) })}`;
  };
  await until("the sealed page ready to answer", 10_000, async () => {
    const v = await cdp.evaluate((await nowSealed()).session, "document.body.dataset.ready ?? 'none'").catch(() => "gone");
    return v === "yes" || v === "none" ? v : undefined;
  }, dumpPress);
  await sleep(400);
  // The sealed frame can be drawn again between the lookup and the press (the debugging protocol then says its session is gone): the
  // document is found again by its address and the press made on the new one.
  for (let attempt = 0; ; attempt++) {
    try {
      const now = (await cdp.documents()).find((d) => d.url === approveSrc) ?? sealed;
      const at = (await cdp.centerOf(now.session, ".seal-button[data-kind=approve]:not(.quiet):not([data-remember])")) ?? press;
      await cdp.click(now.session, at.x, at.y);
      break;
    } catch (err) {
      if (attempt >= 3 || !/Session with given id not found/.test(String((err as Error).message))) throw err;
      await sleep(500);
    }
  }
  await until(`the app to accept the answer for ${card.id}`, 15_000, async () => {
    const text = ctx.appLog();
    if (text.includes(`sealed: answer accepted for ${card.id}`)) return true;
    return refusals(text) > refusedBefore ? fail(`the press in A's frame was refused: ${/sealed: (?:core refused answer|answer held back|answer refused)[^\n]*/.exec(text.slice(text.lastIndexOf("sealed: ") - 1))?.[0] ?? "(see app.log)"}`) : undefined;
  });
  await until("the turn to complete after the press", 90_000, async () => ((await completedAfter(session, first.seq)) ? true : undefined));
  if (!ctx.requests().some((r) => r.toolResult?.text.includes("asked-ok"))) fail("the tool did not run after the press (no asked-ok result reached the model)");
  done.push("Approve pressed in A's own frame (accepted by the app and the core), and the tool ran (asked-ok)");

  // 5. A's page out of the window (B's page opens instead): the next card's buttons are drawn by what else shows them. The
  // window back out of focus: the router puts the card on the island.
  ctx.setMainFront?.(false);
  await clickTree(cdp, "B's sidebar entry", SIDEBAR_ITEMS, "Acceptance cards B");
  await until("A's page gone", 20_000, async () => ((await attr(A, '[data-cards-a="main"]', "data-ids")) === undefined ? true : undefined));
  const second = await send(session, "ACCEPTANCE-CALL ask_card {}");
  const card2 = await until("the second tool card", 90_000, async () => (await cardsNow()).find((c) => c.kind === "tool" && c.session === session && c.id !== card.id));
  await sleep(2_500);
  const log = ctx.appLog();
  const fallback = new RegExp(`fallback card for ${card2.id}`).test(log);
  const docs2 = (await cdp.documents()).filter((d) => d.url.startsWith(sealedUrl(card2.id)));
  const drawn = docs2.map((d) => decodeURIComponent(d.url.slice(sealedUrl(card2.id).length).split("?")[0]!)).join(", ") || "none";
  if (docs2.length === 0 && !fallback) fail(`with A's page out, nothing drew ${card2.id}'s buttons and no fallback card was logged`);
  await ctx.pressCard("the second card, pressed where it is drawn", (c) => c.id === card2.id);
  await until("the second turn to complete", 90_000, async () => ((await completedAfter(session, second.seq)) ? true : undefined));
  done.push(`A's page out: ${card2.id} drawn as [${drawn}], app fallback card ${fallback ? "logged within 2.5 s" : "not logged (a visible button elsewhere, the island's, keeps it back)"}; pressed there, the tool ran again`);

  // 6. Settings -> Tools: the user's own press on the tool's "Always allow" in the window; the next turn calls the tool and no card is raised
  // (the tool runs); then "Always block": no card either, the tool does not run and the model is told the user blocked it in Settings.
  await clickTree(cdp, "the Settings button", "button[aria-label=Settings]");
  await clickTree(cdp, "the Settings window's Tools section", "button.cl-settings__section", "Tools");
  // The plugin's own tools open under its row.
  await clickTree(cdp, "the plugin's tools, unfolded", `section[data-item="${A}"] button[aria-expanded=false]`, undefined, 30_000);
  const radio = (value: string) => `section[data-item="${A}"] [data-tool="ask_card"] [data-setting=permission] button[data-value=${value}]`;
  const pickTool = async (value: string) => {
    await clickTree(cdp, `the tool's ${value} control`, radio(value), undefined, 30_000);
    await until(`the tool's ${value} control marked`, 20_000, async () => {
      for (const d of await treeDocs(cdp)) if ((await cdp.evaluate(d.session, `document.querySelector(${JSON.stringify(radio(value))})?.getAttribute('aria-checked')`).catch(() => null)) === "true") return true;
      return undefined;
    });
  };
  const ranCount = () => ctx.requests().filter((r) => r.toolResult?.text.includes("asked-ok")).length;
  const cardsFor = async () => (await cardsNow()).filter((c) => c.kind === "tool" && c.session === session).map((c) => c.id);
  await pickTool("allow");
  // Renders for the owner (a run that sets MOSS_SHOT_DIR only): the tab in light and in dark, the window's own pixels, headless.
  const shots = process.env.MOSS_SHOT_DIR;
  if (shots !== undefined && shots !== "" && ctx.setAppearance !== undefined) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(shots, { recursive: true });
    for (const scheme of ["light", "dark"] as const) {
      ctx.setAppearance(scheme);
      await sleep(1_500);
      writeFileSync(join(shots, `tools-tab-${scheme}.png`), await cdp.screenshot());
    }
    ctx.setAppearance("system");
  }
  const ranBefore = ranCount();
  const third = await send(session, "ACCEPTANCE-CALL ask_card {}");
  await until("the turn to complete with the tool always allowed", 90_000, async () => ((await completedAfter(session, third.seq)) ? true : undefined), async () => `cards now: ${JSON.stringify(await cardsNow())}; settings: ${JSON.stringify((await rpc.request<unknown>("tool.permissions", {}).catch((e: Error) => String(e.message))))?.slice(0, 600)}; last results: ${JSON.stringify(ctx.requests().slice(-3).map((r) => r.toolResult?.text.slice(0, 160)))}`);
  if (ranCount() <= ranBefore) fail("with Always allow set in Settings the tool did not run (no new asked-ok result reached the model)");
  const stray = (await cardsFor()).filter((id) => id !== card.id && id !== card2.id);
  if (stray.length > 0) fail(`with Always allow set in Settings a card was still raised: ${stray.join(", ")}`);
  await pickTool("deny");
  const ranAllowed = ranCount();
  const fourth = await send(session, "ACCEPTANCE-CALL ask_card {}");
  await until("the turn to complete with the tool always blocked", 90_000, async () => ((await completedAfter(session, fourth.seq)) ? true : undefined), async () => `cards now: ${JSON.stringify(await cardsNow())}; settings: ${JSON.stringify((await rpc.request<unknown>("tool.permissions", {}).catch((e: Error) => String(e.message))))?.slice(0, 600)}; last results: ${JSON.stringify(ctx.requests().slice(-3).map((r) => r.toolResult?.text.slice(0, 160)))}`);
  if (ranCount() > ranAllowed) fail("with Always block set in Settings the tool still ran");
  if (!ctx.requests().some((r) => r.toolResult?.text.includes("blocked this tool in Settings"))) fail("with Always block set the model was not told the user blocked the tool in Settings");
  const strayDeny = (await cardsFor()).filter((id) => id !== card.id && id !== card2.id);
  if (strayDeny.length > 0) fail(`with Always block set in Settings a card was raised: ${strayDeny.join(", ")}`);
  await pickTool("ask");
  done.push("Settings -> Tools: Always allow pressed in the window, the next turn ran the tool with no card; Always block pressed, the next turn raised no card, the tool did not run and the model was told the user blocked it in Settings; Ask restored");
  done.push(await noticesPillPress(ctx));
  await noticesStripPictures(ctx);
  if (process.platform === "win32") {
    await reviewWindowsFolder(ctx);
    done.push("The Windows folder notice opened a local card and Allow changes cleared just that folder.");
  }
  return done.join("; ");
}

async function reviewWindowsFolder({ cdp, home, pressCard }: ExampleCtx): Promise<void> {
  const { readFileSync } = await import("node:fs");
  const page = cdp.mainPage()!;
  const record = () => (JSON.parse(readFileSync(join(home, "run", "peer-roots.json"), "utf8")) as { unchecked: { path: string }[] }).unchecked;
  const press = async (selector: string) => {
    const at = await until(selector, 15_000, () => cdp.centerOf(page, selector));
    await cdp.click(page, at.x, at.y);
  };
  if (!(await cdp.evaluate(page, "!!document.querySelector('[data-notices-list]')"))) await press("[data-notices-row]");
  await press("[data-notice-id=folder-notice] [data-review-folder]");
  if (record()[0]?.path !== join(home, "folder-to-check")) fail("The folder must stay unchecked until the card is answered.");
  await pressCard("Allow changes to the checked folder", (card) => card.kind === "confirm" && !card.session && !card.pluginId);
  await until("the checked folder and its notice cleared", 15_000, async () =>
    record().length === 0 && !(JSON.parse(readFileSync(join(home, "notices.json"), "utf8")) as { notices: { id: string }[] }).notices.some((n) => n.id === "folder-notice") ? true : undefined);
}

/** Pictures of the notices button and its open list in the main window, light then dark,
 *  printed into the job log in the pictures format (`@@BEGIN <label> <name> <bytes> <sha256>`, `@@D <base64>` lines, `@@END`), as a
 *  JPEG (quality 85) from the window's own capture. It only looks and prints: nothing here fails the row. */
async function noticesStripPictures(ctx: ExampleCtx): Promise<void> {
  const { cdp } = ctx;
  const label = "cards-notices-strip";
  try {
    await escape(cdp).catch(() => undefined);
    await sleep(1_000);
    const page = cdp.mainPage();
    const visible = page === undefined ? false : (await cdp.evaluate(page, "(() => { const e = document.getElementById('moss-notices'); return e !== null && !e.hidden && e.getClientRects().length > 0; })()").catch(() => false)) === true;
    if (page === undefined || !visible) {
      console.error("notices strip picture: SKIPPED (no notice)");
      return;
    }
    const { createHash } = await import("node:crypto");
    const schemes = ctx.setAppearance !== undefined ? (["light", "dark"] as const) : (["light"] as const);
    if (ctx.setAppearance === undefined) console.error("notices strip picture: light only (this build has no appearance seam)");
    for (const scheme of schemes) {
      ctx.setAppearance?.(scheme);
      await sleep(1_500);
      for (const state of ["button", "open"]) {
        const r = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "jpeg", quality: 85 }, page);
        const bytes = Buffer.from(r.data, "base64");
        const name = `notices-${state}-${scheme}.jpg`;
        const lines = [`@@BEGIN ${label} ${name} ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`];
        const b64 = bytes.toString("base64");
        for (let i = 0; i < b64.length; i += 3000) lines.push(`@@D ${b64.slice(i, i + 3000)}`);
        lines.push("", `@@END ${label} ${name}`);
        console.error(lines.join("\n"));
        const pill = JSON.parse(String(await cdp.evaluate(page, PILL_READ))) as PillRead;
        if (!pill.onPill) throw new Error("notices button is covered");
        await cdp.click(page, pill.x!, pill.y!);
        await sleep(350);
      }
    }
  } catch (e) {
    console.error(`notices strip picture: SKIPPED (${String((e as Error)?.message ?? e).slice(0, 200)})`);
  } finally {
    ctx.setAppearance?.("system");
  }
}

/** What the main window's page says of the Notices pill: its centre, what the page has at that point, and whether the core's page is up. */
const PILL_READ = `(() => {
  const p = document.querySelector('#moss-notices .moss-notices__pill');
  const pg = document.getElementById('moss-page');
  const page = !!pg && !pg.hidden && !pg.hasAttribute('data-aside');
  const panel = !!document.querySelector('#moss-notices .moss-notices__panel');
  if (!p) return JSON.stringify({ pill: false, page, panel });
  const r = p.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return JSON.stringify({ pill: false, page, panel, why: 'the pill has no box' });
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  const name = (e) => e ? e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '') : 'nothing';
  return JSON.stringify({ pill: true, x, y, onPill: !!hit && (p === hit || p.contains(hit)), hit: name(hit), page, panel, win: [innerWidth, innerHeight] });
})()`;
interface PillRead { pill: boolean; x?: number; y?: number; onPill?: boolean; hit?: string; page: boolean; panel: boolean; why?: string; win?: number[] }

/** A real press on the Notices pill at its centre with a core page open over the window: the page is the setup guide (Settings' "Open the setup
 *  guide", the person's own way to it), the element the page has at the pill's centre is the pill, a trusted press there opens the notices list, and
 *  the list and the page are closed again (the pill, then the guide's "Skip for now"). Without a pill the row fails, naming what the engine holds. */
async function noticesPillPress(ctx: ExampleCtx): Promise<string> {
  const { cdp } = ctx;
  const read = async (): Promise<PillRead> => {
    const page = await cdp.mainPageNow();
    if (page === undefined) return { pill: false, page: false, panel: false, why: "no main window page is attached" };
    return JSON.parse(String(await cdp.evaluate(page, PILL_READ).catch(() => "{\"pill\":false,\"page\":false,\"panel\":false,\"why\":\"the page did not answer\"}"))) as PillRead;
  };
  await escape(cdp).catch(() => undefined);
  // The window reads the engine's list at its start and again on the engine's ready signal while no read has worked, and when the engine says it changed.
  // No pill within the wait is a FAIL below: the engine is not told anything to make the window draw it.
  const first = await until("the Notices pill (a notice this run's engine was given)", 20_000, async () => { const r = await read(); return r.pill ? r : undefined; }).catch(() => undefined);
  if (first === undefined) {
    // What the engine and the window each say, so the cause is in the line: the file the run seeded, the engine's own list, and the strip's element.
    const { readFileSync } = await import("node:fs");
    const file = (() => { try { return `${readFileSync(join(ctx.home, "notices.json"), "utf8").length} bytes`; } catch (e) { return `unreadable (${(e as NodeJS.ErrnoException).code ?? "?"})`; } })();
    const listed = await ctx.rpc.request<{ notices: { kind: string }[] }>("notices.list", {}).then((r) => `${r.notices.length} notice(s): ${r.notices.map((n) => n.kind).join(", ")}`, (e: unknown) => `refused: ${String((e as Error).message).slice(0, 100)}`);
    const main = cdp.mainPage();
    const strip = main === undefined ? "no main page" : String(await cdp.evaluate(main, "(() => { const e = document.getElementById('moss-notices'); return e ? 'hidden=' + e.hidden + ' children=' + e.children.length + ' url=' + location.href.slice(0, 60) : 'no #moss-notices in ' + location.href.slice(0, 60); })()").catch((e: unknown) => `unreadable: ${String(e).slice(0, 80)}`));
    throw new Error(`FAIL the Notices pill: the window drew no pill within 20 s while the engine held a notice (${JSON.stringify(await read())}; notices.json in the run's home: ${file}; the engine's list: ${listed}; the strip: ${strip})`);
  }
  const page = cdp.mainPage()!;
  const pageUp = async (up: boolean) => until(`the core's page ${up ? "over" : "gone from"} the window`, 20_000, async () => (((await read()).page === up) ? true : undefined), async () => JSON.stringify(await read()));
  let opened = false;
  try {
    await openSettingsSection(ctx, "Account");
    await clickShown(ctx, "Settings' Open the setup guide", "button.cl-settings__button", "Open the setup guide");
    await pageUp(true);
    await sleep(500);
    const withPage = await read();
    if (!withPage.pill) fail(`with the core's page open the Notices pill is not drawn (${JSON.stringify(withPage)})`);
    if (withPage.onPill !== true) fail(`with the core's page open, the element at the Notices pill's centre (${Math.round(withPage.x!)},${Math.round(withPage.y!)}) is ${withPage.hit}, not the pill (the page covers it) [apps/desktop/src/core/root.css #moss-main, #moss-notices]`);
    await cdp.click(page, withPage.x!, withPage.y!);
    opened = true;
    await until("the notices list after a press on the pill", 15_000, async () => (((await read()).panel) ? true : undefined), async () => `the press at ${Math.round(withPage.x!)},${Math.round(withPage.y!)} hit ${withPage.hit}; ${JSON.stringify(await read())}`);
    const items = Number(await cdp.evaluate(page, "document.querySelectorAll('#moss-notices .moss-notices__item').length").catch(() => 0));
    // The list closed again by a press on the pill (which sits lower with the list above it), then the page.
    const shut = await read();
    if (shut.pill && shut.onPill === true) await cdp.click(page, shut.x!, shut.y!);
    await until("the notices list closed", 15_000, async () => (((await read()).panel) ? undefined : true));
    opened = false;
    const skip = await until("the guide's Skip for now", 15_000, async () => cdp.centerOf(page, "[data-moss-welcome=skip]").catch(() => undefined));
    await cdp.click(page, skip.x, skip.y);
    await pageUp(false);
    return `the Notices pill at its centre (${Math.round(withPage.x!)},${Math.round(withPage.y!)}) took a press with the core's page open (the setup guide): the element there was the pill (${withPage.hit}), the list opened (${items} notice(s)) and closed again, then the page closed with Skip for now`;
  } finally {
    // Whatever failed above, the run's window is left as it was found: the list shut, the page closed.
    if (opened) { const r = await read(); if (r.pill && r.x !== undefined) await cdp.click(page, r.x, r.y!).catch(() => undefined); }
    if ((await read()).page) { const sk = await cdp.centerOf(page, "[data-moss-welcome=skip]").catch(() => undefined); if (sk !== undefined) await cdp.click(page, sk.x, sk.y).catch(() => undefined); }
  }
}
