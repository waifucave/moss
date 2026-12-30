// The surface rules' own clause (F4, the owner's ruling of 2026-11-15: no infrastructure in the core or the app that only one
// plugin uses). A copy of the pill, folder-installed under another id behind its OK card, holds the same capabilities as the
// bundled one and takes its place; the same rows must hold:
//   * its OK card says what the copy does, in the plain lines the catalog gives (on top of everything, sends messages as you),
//     and the copy runs after the press on it;
//   * a session's card waits in the window while the copy is there: a plugin's part on the screen stands down for it, and the
//     card is answered by a real press in the window;
//   * the copy pill sends the user's words as the user on a real press of its Send circle (a click the page makes itself is no
//     press), and the bot's conversation holds them;
//   * a folder plugin with user.send held to a button for 6 s with a real press, released, and sending 3 s later sends the user's
//     words once (the hold's release gives its frame one send within 30 s, its activation long gone); a second send on that
//     release and a send after a press with no release are refused;
//   * the bundled pill comes back when switched on, and the copy is removed.
// Nothing here names the bundled plugin's id but to switch it off and on: the copy is the pill's own sources, built into a client
// module and given another id and name.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildPluginModule } from "../../packages/core/src/registry/build";
import { fail, layerDocs, sleep, until, type ExampleCtx } from "./example-steps";

export const SURFACE_COPY_STEP = "a folder-installed copy of the pill, under another id and behind its OK card (on top of everything, sends as you), takes the bundled one's place: a third-party part on the screen stands down while a session's card waits, and the card is answered by a real press in the window; its Send circle sends the user's words as the user on a real press and nothing on a click the page made; a folder plugin whose button was held 6 s and released sends once 3 s later, and not without a release or twice";

const PLUGINS = resolve(import.meta.dir, "..", "..", "plugins", "moss", "plugins");
const HOLD = resolve(import.meta.dir, "fixtures", "acceptance-hold");
/** R12's fixture: a third-party click-through part at the top centre of the screen (it holds no card). */
const COVER = resolve(import.meta.dir, "fixtures", "acceptance-cover");
const COVER_ID = "acceptance-cover";
const HOLD_ID = "acceptance-hold";

export type Mirror = "pill";
export const MIRROR_ID: Readonly<Record<Mirror, string>> = { pill: "mirror-pill" };
const MIRROR_NAME: Readonly<Record<Mirror, string>> = { pill: "Mirror pill" };
/** The bundled plugin the copy stands in for (switched off while the copy runs, on again after). */
const BUNDLED: Readonly<Record<Mirror, string>> = { pill: "moss/pill" };

/** The OK card's plain lines for what the copy holds (the catalog's `ok` words). */
export const MIRROR_OK_LINES: Readonly<Record<Mirror, readonly string[]>> = {
  pill: ["shows all your approval cards, whichever bot or plugin asks, and takes your yes or no on them", "shows windows on top of everything else on your screen", "sends messages to your bots and sessions as you, with text it chooses, when you click or press a key in its window, or press its own key anywhere in MOSS Code's window, or up to 30 seconds after you let go; and, while a talk you opened with a press is on, sends that one session what it hears you say", "adds items to the menu in your menu bar"],
};

/** A copy's manifest: the bundled one's, with an id and a name of its own and its client built to one module. Its capabilities, its
 *  surface's `window` fields and its tray line are the bundled plugin's own, so what it may do is what its OK card says. */
export function mirrorManifest(kind: Mirror): Record<string, unknown> {
  const src = JSON.parse(readFileSync(join(PLUGINS, kind, "moss.json"), "utf8")) as Record<string, unknown> & { contributes: Record<string, unknown>; client: Record<string, unknown> };
  // The strings: the part's own English is built in, so the copy needs no locale file of the bundled plugin's namespace.
  const { locales: _locales, ...contributes } = src.contributes;
  return { ...src, id: MIRROR_ID[kind], name: MIRROR_NAME[kind], client: { ...src.client, entry: "client/index.js" }, contributes };
}

/** Writes a copy's folder under `root` and returns its path. The client is the bundled plugin's own source, built the way the
 *  registry builds a client entry (everything bundled in but the layers' bare imports). */
export async function buildMirror(kind: Mirror, root: string): Promise<string> {
  const dir = join(root, MIRROR_ID[kind]);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "client"), { recursive: true });
  writeFileSync(join(dir, "moss.json"), `${JSON.stringify(mirrorManifest(kind), null, 2)}\n`);
  await buildPluginModule({ entry: join(PLUGINS, kind, "client", "index.tsx"), outFile: join(dir, "client", "index.js"), side: "client" });
  if (!existsSync(join(dir, "client", "index.js"))) throw new Error(`the ${kind} copy's client wasn't built`);
  return dir;
}

interface PluginCard { id: string; kind: string; pluginId?: string }
const okCardOf = (ctx: ExampleCtx, id: string) => async (): Promise<PluginCard | undefined> =>
  (await ctx.rpc.request<{ cards: PluginCard[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === id);

export async function surfaceCopyStep(ctx: ExampleCtx, session: string, /** The session whose tool call raises the card. */ asking: string = session): Promise<string> {
  // lane HS: the screen's surfaces (the copy, the hold fixture, the cover) are the background host's documents while one
  // runs; the window's own card is the window's.
  const { rpc } = ctx;
  const cdp = ctx.screenCdp ?? ctx.cdp;
  const setFront = ctx.setMainFront;
  if (setFront === undefined) return fail("this run has no seam to say the window is in front");
  const said: string[] = [];
  const installed: string[] = [];
  const switchedOff: string[] = [];
  let fixtureCard: string | undefined;
  try {
    // 1. The copy installs behind its OK card, which says what it holds, and runs once pressed.
    for (const kind of ["pill"] as const) {
      const folder = await buildMirror(kind, ctx.root);
      const r = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: folder } }, 60_000);
      if (r.id !== MIRROR_ID[kind]) fail(`the ${kind} copy installed as ${r.id}`);
      installed.push(r.id);
      const card = await until(`the ${kind} copy's OK card`, 30_000, okCardOf(ctx, r.id), async () => "no plugin-ok card");
      const text = JSON.stringify((await rpc.request<{ card: unknown }>("card.get", { id: card.id })).card);
      for (const line of MIRROR_OK_LINES[kind]) if (!text.includes(line)) fail(`the ${kind} copy's OK card doesn't say "${line}": ${text.slice(0, 300)}`);
      await ctx.pressCard(`the ${kind} copy's OK card`, (c) => c.id === card.id);
      await until(`the ${kind} copy running`, 60_000, async () => ((await rpc.request<{ plugin: { state: string } }>("plugin.get", { id: r.id }).catch(() => undefined))?.plugin.state === "running" ? true : undefined),
        async () => JSON.stringify(await rpc.request("plugin.get", { id: r.id }).catch(() => null)).slice(0, 300));
    }
    said.push("the copy installed behind an OK card that names what it holds, and runs after the press");
    // R12 (the controller's ruling): a third-party on-screen part that holds no card, at the top centre of the screen, stands
    // down while a card waits.
    {
      const cr = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: COVER } }, 60_000);
      if (cr.id !== COVER_ID) fail(`${COVER_ID} installed as ${cr.id}`);
      installed.push(cr.id);
      const ccard = await until(`${COVER_ID}'s OK card`, 30_000, okCardOf(ctx, COVER_ID));
      await ctx.pressCard(`${COVER_ID}'s OK card`, (c) => c.id === ccard.id);
      await until(`${COVER_ID}'s part on the screen`, 60_000, async () => ((await layerDocs(cdp, COVER_ID)).length > 0 ? true : undefined));
    }

    // 2. The copy takes the bundled pill's place: that one is switched off (as a user would in the Plugins page), the copy's window draws.
    for (const kind of ["pill"] as const) {
      await rpc.request("plugin.setEnabled", { id: BUNDLED[kind], enabled: false }, 30_000);
      switchedOff.push(BUNDLED[kind]);
    }
    await until("the copy pill's surface document", 40_000, async () => ((await layerDocs(cdp, MIRROR_ID.pill)).length > 0 ? true : undefined));
    if ((await layerDocs(cdp, "moss")).some((d) => /[?&]surface=pill/.test(d.url))) fail("the bundled pill's document is still there with it switched off");

    // 3. A session's pending card waits in the window; the screen's third-party part stands down for it.
    if (ctx.inspectTurn === undefined) return fail("this run has no inspected turn");
    let looked = false;
    // At its ordinary level a coding session writes without asking; at "Ask always" its write raises a card.
    await rpc.request("session.setLevel", { id: asking, level: "ask" });
    const turned = await ctx.inspectTurn(asking, "ACCEPTANCE-WRITE: write the file", 200_000, async () => {
    const card = (await rpc.request<{ cards: { id: string; kind: string; session?: string }[] }>("card.list")).cards.find((c) => (c.kind === "tool" || c.kind === "agent-permission") && c.session === asking);
    if (card === undefined || looked) return;
    looked = true;
    fixtureCard = card.id;
    const surfaceLines = (ref: string) => ctx.appLog().split("\n").filter((l) => l.includes(`surface: ${ref} `));
    const coverRef = `${COVER_ID}#cover`;
    await until("the cover hidden while the card waits", 20_000, async () => (/hidden while a card is pending/.test(surfaceLines(coverRef).at(-1) ?? "") ? true : undefined), async () => surfaceLines(coverRef).slice(-2).join(" | ") || "no line for the cover");
    said.push("R12: the cover (a third-party part holding no card) stood down while the card waited");

    // 4. The card is in the window, in front or not, and nothing of it is drawn on the screen.
    const places = () => [...ctx.appLog().matchAll(new RegExp(`router: ${card.id} placed (\\w+)`, "g"))].map((m) => m[1]!);
    await until("the router placing the card", 30_000, async () => (places().length > 0 ? true : undefined));
    setFront(true);
    await sleep(1_500);
    setFront(false);
    await sleep(1_500);
    if (places().some((p) => p !== "conversation" && p !== "strip")) fail(`the card left the window: ${places().join(", ")}`);
    if (ctx.screenCdp !== undefined && [...ctx.screenCdp.frames.values()].some((f) => f.url.startsWith(`moss-sealed://card/${encodeURIComponent(card.id)}/`))) fail("the background host drew the card");
    said.push("the card stayed in the window, in front and behind, and the screen drew none of it");

    // 5. A press in the window answers the card.
    if (!/hidden while a card is pending/.test(surfaceLines(coverRef).at(-1) ?? "")) fail(`the cover was not hidden when the card was pressed: ${surfaceLines(coverRef).slice(-2).join(" | ")}`);
    });
    await rpc.request("session.setLevel", { id: asking, level: null });
    // The turn's end pressed it where it was drawn (`inspectTurn` presses each card as a person does).
    if (!looked || fixtureCard === undefined) fail("the session's turn raised no card");
    if (!ctx.appLog().includes(`sealed: answer accepted for ${fixtureCard}`)) fail(`the card was not answered by a press: ${turned.cards.join("; ")}`);
    fixtureCard = undefined;
    said.push(`a real press on the window's sealed Approve answered the card`);

    // 6. The copy pill sends the user's words as the user, on a real press of its Send circle.
    const tag = `ACCEPTANCE-MIRROR-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    const BOX = "textarea.clp-input";
    const SEND = "button.clp-circle[data-role=send]";
    const box = await until("the copy pill's text box", 30_000, async () => {
      for (const d of await layerDocs(cdp, MIRROR_ID.pill)) if ((await cdp.evaluate(d.session, `!!document.querySelector('${BOX}')`).catch(() => false)) === true) return d;
      return undefined;
    });
    // It rests off the screen until it is called, as the bundled one does.
    await ctx.tap?.();
    if (ctx.tap !== undefined) await until("the copy pill called by a four-finger tap", 20_000, async () => (/surface: pill summoned[^\n]* by the four-finger tap/.test(ctx.appLog()) ? true : undefined));
    const s = box.session;
    await cdp.evaluate(s, `(() => { const t = document.querySelector('${BOX}'); t.focus(); return true; })()`);
    await cdp.send("Input.insertText", { text: `${tag} say hello from the copy pill` }, s);
    await sleep(500);
    const typed = String(await cdp.evaluate(s, `document.querySelector('${BOX}').value`));
    if (!typed.includes(tag)) fail(`the copy pill's text box shows "${typed.slice(0, 60)}" after typing`);
    // An offscreen window gets no animation frames, so the pill stays at its resting size: there the page is given room (as the pill row does). Where the
    // host's surfaces are real visible windows (CI's Linux xvfb: xvfb-visible.ts says so in the log) the pill is laid out as a person's is, and nothing is forced.
    const realWindows = /window: visible-on-xvfb: \S+ is served by Xvfb/.test(ctx.appLog());
    if (!realWindows) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 720, height: 160, deviceScaleFactor: 1, mobile: false }, s).catch(async () => {
        const top = (await cdp.documents()).find((d) => d.url.includes("surface=pill"));
        if (top === undefined) fail("the copy pill's window has no page of its own to give room");
        await cdp.send("Emulation.setDeviceMetricsOverride", { width: 720, height: 160, deviceScaleFactor: 1, mobile: false }, top!.session);
      });
    }
    await sleep(600);
    // First the page's own click: no person's press behind it, so nothing is sent.
    await cdp.evaluate(s, `document.querySelector('${SEND}')?.click()`).catch(() => undefined);
    await sleep(1_500);
    const before = JSON.stringify(await ctx.history(session));
    if (before.includes(tag)) fail("the copy pill sent the user's words on a click the page made itself");
    // The refused click can leave the pill re-laying itself out (it shrinks, then grows with the text): wait until the page's size and the
    // circle's rectangle are the same in two reads in a row, then take the centre from that read, never from one taken while it moved.
    type Read = { size: [number, number]; circle: [number, number, number, number] | null; textLen: number | null };
    const readPill = async (): Promise<Read | undefined> => {
      const raw = await cdp.evaluate(s, `(() => { const r = document.querySelector('${SEND}')?.getBoundingClientRect(); return JSON.stringify({ size: [innerWidth, innerHeight], circle: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null, textLen: document.querySelector('${BOX}')?.value.length ?? null }); })()`).catch(() => undefined);
      return typeof raw === "string" ? (JSON.parse(raw) as Read) : undefined;
    };
    let last: Read | undefined;
    const settled = await until("the copy pill to settle (its size and its Send circle unchanged in two reads)", 15_000, async () => {
      const now = await readPill();
      const same = now !== undefined && now.circle !== null && last !== undefined && JSON.stringify(now) === JSON.stringify(last);
      last = now;
      if (!same) { await sleep(250); return undefined; }
      return now;
    });
    const btn = { x: settled.circle![0] + settled.circle![2] / 2, y: settled.circle![1] + settled.circle![3] / 2 };
    // What the click meets: the element under that point must be the Send circle (or inside it); a moved layout says so here.
    const hit = String(await cdp.evaluate(s, `(() => { const e = document.elementFromPoint(${btn.x}, ${btn.y}); return e && e.closest('${SEND}') ? 'send' : (e ? e.tagName.toLowerCase() + (e.className ? '.' + String(e.className).split(' ')[0] : '') : 'nothing'); })()`).catch((e: unknown) => `evaluate failed: ${String(e)}`));
    console.log(`acceptance: surface-copy: the copy pill's press at ${Math.round(btn.x)},${Math.round(btn.y)}: ${JSON.stringify({ ...settled, under: hit })}`);
    if (hit !== "send") fail(`the copy pill's Send circle is not under the point the press was aimed at (${Math.round(btn.x)},${Math.round(btn.y)}): that point holds ${hit}, the page is ${settled.size.join("x")} and the circle ${JSON.stringify(settled.circle)}: the pill's layout moved`);
    // Only what the app logged AFTER this press tells why it sent nothing (an earlier "send: refused" is the page's own click, refused on purpose).
    const logFrom = ctx.appLog().length;
    await cdp.click(s, btn.x, btn.y);
    await until("the user's words in the bot's conversation, sent by the copy pill", 40_000, async () => (JSON.stringify(await ctx.history(session)).includes(tag) ? true : undefined),
      async () => {
        const after = ctx.appLog().slice(logFrom).split("\n").filter((l) => /send:|press:|surface: pill bounds|sealed:/.test(l)).slice(-8).join(" | ");
        const page = await cdp.evaluate(s, `(() => { const t = document.querySelector('${BOX}'); const c = document.querySelector('${SEND}'); const r = c && c.getBoundingClientRect(); return JSON.stringify({ size: [innerWidth, innerHeight], textLen: t ? t.value.length : null, circle: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null, disabled: c ? c.disabled : null, role: c ? c.dataset.role : null }); })()`).catch((e: unknown) => `unreadable: ${String(e).slice(0, 60)}`);
        return `the app's log after the press (${after.length > 0 ? after : "nothing"}); the pill's page now: ${String(page)}; the press was aimed at ${Math.round(btn.x)},${Math.round(btn.y)}`;
      });
    said.push("the copy pill sent the user's words as the user on a real press, and sent nothing on a click the page made itself");

    // 7. user.send after a hold: a real press held for 6 s and released, the page sends 3 s later (no click of its own, no activation).
    const hr = await rpc.request<{ id: string }>("plugin.install", { source: { from: "folder", path: HOLD } }, 60_000);
    if (hr.id !== HOLD_ID) fail(`${HOLD_ID} installed as ${hr.id}`);
    installed.push(hr.id);
    const hcard = await until(`${HOLD_ID}'s OK card`, 30_000, okCardOf(ctx, HOLD_ID));
    await ctx.pressCard(`${HOLD_ID}'s OK card`, (c) => c.id === hcard.id);
    const hdoc = await until("the hold fixture's surface document", 60_000, async () => {
      for (const d of await layerDocs(cdp, HOLD_ID)) if ((await cdp.evaluate(d.session, `typeof globalThis.__holdSend === "function" && !!document.querySelector('[data-hold=button]')`).catch(() => false)) === true) return d;
      return undefined;
    });
    const hs = hdoc.session;
    if (!realWindows) await cdp.send("Emulation.setDeviceMetricsOverride", { width: 720, height: 160, deviceScaleFactor: 1, mobile: false }, hs).catch(() => undefined);
    await sleep(600);
    const HB = "[data-hold=button]";
    const hbtn = await until("the hold button's place", 15_000, async () => cdp.centerOf(hs, HB).catch(() => undefined));
    const mouse = (type: "mousePressed" | "mouseReleased") => cdp.send("Input.dispatchMouseEvent", { type, x: hbtn.x, y: hbtn.y, button: "left", clickCount: 1, buttons: type === "mousePressed" ? 1 : 0 }, hs);
    const sendLater = async (text: string) => String(await cdp.evaluate(hs, `globalThis.__holdSend(${JSON.stringify({ session })}, ${JSON.stringify(text)})`).catch((e: unknown) => `evaluate failed: ${String(e)}`));
    const seenCount = async (t: string) => (JSON.stringify(await ctx.history(session)).split(t).length - 1);
    // (a) A press with no release behind it: 3 s later the one-second rule has run out, so the send is refused and nothing arrives.
    const noRelease = `ACCEPTANCE-NOREL-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    await mouse("mousePressed");
    await sleep(3_000);
    const refusedNoRelease = await sendLater(noRelease);
    if (!refusedNoRelease.startsWith("refused")) fail(`a send 3 s after a press with no release was not refused: ${refusedNoRelease}`);
    // (b) A new press, held 6 s, released, then 3 s later: the words arrive once.
    await mouse("mouseReleased");
    const held = `ACCEPTANCE-HOLD-${Math.random().toString(16).slice(2, 10).toUpperCase()}`;
    await mouse("mousePressed");
    await sleep(6_000);
    await mouse("mouseReleased");
    await sleep(3_000);
    const sent = await sendLater(held);
    if (sent !== "sent") fail(`the send 3 s after a held press's release said "${sent}": ${ctx.appLog().split("\n").filter((l) => /send:/.test(l)).slice(-3).join(" | ")}`);
    await until("the held words in the bot's conversation", 40_000, async () => ((await seenCount(held)) >= 1 ? true : undefined));
    // (c) One release covers one send.
    const second = await sendLater(`${held}-AGAIN`);
    if (!second.startsWith("refused")) fail(`a second send on one release was not refused: ${second}`);
    await sleep(1_500);
    if ((await seenCount(held)) !== 1 || (await seenCount(noRelease)) !== 0 || JSON.stringify(await ctx.history(session)).includes("-AGAIN")) fail("the bot's conversation doesn't hold the held words exactly once and nothing else");
    said.push("a press held 6 s and released let the page send once 3 s later (the words arrived once); a second send on that release, and a send after a press with no release, were refused");
    return said.join("; ");
  } finally {
    if (fixtureCard !== undefined) await ctx.denyCard(fixtureCard).catch(() => undefined);
    for (const id of switchedOff) await rpc.request("plugin.setEnabled", { id, enabled: true }, 30_000).catch(() => undefined);
    for (const id of installed.reverse()) {
      const rm = await rpc.request<{ card?: string }>("plugin.remove", { id }).catch(() => undefined);
      if (rm?.card !== undefined) await ctx.approveCard(rm.card).catch(() => undefined);
    }
    setFront(false);
    rmSync(join(ctx.root, MIRROR_ID.pill), { recursive: true, force: true });
  }
}
