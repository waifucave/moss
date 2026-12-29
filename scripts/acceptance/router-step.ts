// The router row (lane RT, spec revision 19 §3.5, ruling A): the engine's router places every pending card from the presence
// MOSS Code's main process reports, and the window and the island follow it. A card about what the person started (a plugin's
// OK card, from the run's own fixture) is placed in the focused window's strip (drawn by the window itself, over itself) and
// its Approve is pressed there and taken; with the window behind (the seam's "back": a headless window is never the focused
// one, and stays visible) it stays in the window, and the next one raised then waits there too: never on the island, which is
// for what a session asks (the owner, 2026-12-29). Each placement is read from the app's own `router:` lines (ids and places only).
import { join } from "node:path";
import { fail, sleep, until, type ExampleCtx } from "./example-steps";
import { routerDiagnosis } from "./router-diagnosis";

export const ROUTER_STEP = "the engine's router: a card about what the person started is placed in the focused window's strip and its Approve is taken there; with the window behind it stays in the window, as the next one does, and never goes to the island";

const ID = "acceptance-router";
interface Card { id: string; kind: string; pluginId?: string }

export async function routerStep(ctx: ExampleCtx): Promise<string> {
  if (ctx.setMainFront === undefined) fail("this run has no seam to say the window is in front");
  const front = ctx.setMainFront!;
  const { rpc, cdp } = ctx;
  const lines: string[] = [];
  const logHas = (re: RegExp) => ctx.appLog().split("\n").some((l) => re.test(l));
  /** The address of the card's Approve where the window itself draws it, over itself, if it does. */
  const ownPage = async (id: string) => {
    for (const d of await cdp.documents()) {
      const urls = JSON.parse(String(await cdp.evaluate(d.session, "JSON.stringify([...document.querySelectorAll('.cl-settings__cards iframe')].map((f) => f.src))").catch(() => "[]"))) as string[];
      const at = urls.find((u) => decodeURIComponent(u).startsWith(`moss-sealed://card/${id}/button:`));
      if (at !== undefined) return at;
    }
    return undefined;
  };
  /** The card has no window of its own: none of its pages is a window's. */
  const noWindow = (id: string): void => {
    if ([...cdp.frames.values()].some((f) => f.type === "page" && decodeURIComponent(f.url).startsWith(`moss-sealed://card/${id}/`))) fail("the card came up in a window of its own");
  };
  /** What a failed wait on this card's strip or island adds to its failure text (ids and places only; router-diagnosis.ts). */
  const diagnoseCard = (id: string) => async (): Promise<string> => {
    const documents = await cdp.documents();
    return routerDiagnosis({ appLog: ctx.appLog(), cardId: id, documents, silent: cdp.silent });
  };
  const stateOf = async () => (await rpc.request<{ plugin?: { state?: string } }>("plugin.get", { id: ID }).catch(() => undefined))?.plugin?.state;
  try {
    // 1. The window focused: a plugin's OK card (no session) goes to the window's strip.
    front(true);
    await sleep(500);
    await rpc.request("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", ID) } }, 60_000);
    const ok = await until(`${ID}'s OK card`, 60_000, async () => (await rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === ID));
    const placed = (id: string, where: string) => new RegExp(`router: ${id} placed ${where}`);
    await until("the router placing the OK card in the window's strip", 20_000, () => (logHas(placed(ok.id, "strip \\(code main\\)")) ? true : undefined));
    const stripUrl = await until("the window's strip drawing the OK card", 20_000, () => ownPage(ok.id), diagnoseCard(ok.id));
    noWindow(ok.id);
    lines.push("a card with no session, the window focused: placed in the window, which drew it over itself, in no window of its own");
    // 2. Visible but not focused: it stays in the window; the island never takes it, and nothing of its own comes up over the screen.
    const onIsland = (id: string) => logHas(placed(id, "island")) || logHas(new RegExp(`the fallback card for ${id}`));
    front(false);
    await sleep(4_000);
    if (onIsland(ok.id)) fail(`the OK card left the window for the screen when the window went behind: ${await diagnoseCard(ok.id)()}`);
    noWindow(ok.id);
    lines.push("the window visible but not focused: the card stayed in the window, on no island and in no window of its own");
    // 3. Focused again: its Approve there is taken.
    front(true);
    await sleep(500);
    // The strip's own page is drawn a moment after the router's line (it loads, offscreen): the press below prefers it when it is
    // there and, when it is not yet, takes the island's frame that is still standing (a stale frame of the same card, which the app
    // accepts), so the row waits for the strip's page, as step 1 does, before it presses (a Linux run answered on the island here).
    await until("the window's strip drawing the OK card still", 20_000, () => ownPage(ok.id), diagnoseCard(ok.id));
    // The run's app log is two files joined (its own output, then the home's app.log), so a position in it moves: each card's
    // id is unique, and the whole log is read.
    await ctx.pressCard(`${ID}'s OK card`, (c) => c.id === ok.id);
    const after = ctx.appLog();
    if (!after.includes(`sealed: answer accepted for ${ok.id}`)) fail(`the OK card's Approve in the strip wasn't taken: ${after.split("\n").filter((l) => l.includes("sealed:") && l.includes(ok.id)).slice(-4).join(" | ").slice(0, 400)}`);
    if (!new RegExp(`sealed: press on ${ok.id} button:`).test(after) || new RegExp(`sealed: press on ${ok.id} \\S+ in moss/island#island`).test(after)) fail(`the OK card was answered, but not by a press in the window: ${after.split("\n").filter((l) => l.includes("sealed:") && l.includes(ok.id)).slice(-4).join(" | ").slice(0, 400)}`);
    await until(`${ID} running`, 60_000, async () => ((await stateOf()) === "running" ? true : undefined));
    lines.push("its Approve pressed in the window's strip: taken by the app and the core, the plugin running");
    // 4. No window focused: the next one (the same plugin's OK card again, after it is removed) waits in the window too, and is
    // pressed there once the window is in front.
    const gone = await rpc.request<{ card?: string }>("plugin.remove", { id: ID }, 30_000);
    if (gone.card !== undefined) await ctx.approveCard(gone.card);
    await until(`${ID} removed`, 30_000, async () => ((await stateOf()) === undefined ? true : undefined));
    front(false);
    await sleep(500);
    await rpc.request("plugin.install", { source: { from: "folder", path: join(import.meta.dir, "fixtures", ID) } }, 60_000);
    const again = await until(`${ID}'s second OK card`, 60_000, async () => (await rpc.request<{ cards: Card[] }>("card.list")).cards.find((c) => c.kind === "plugin-ok" && c.pluginId === ID && c.id !== ok.id));
    await until("the router placing the second OK card in the window behind", 20_000, () => (logHas(placed(again.id, "strip \\(code main\\)")) ? true : undefined));
    await sleep(4_000);
    if (onIsland(again.id)) fail(`the second OK card came up over the screen with the window behind: ${await diagnoseCard(again.id)()}`);
    front(true);
    await until("the window's strip drawing the second OK card", 20_000, () => ownPage(again.id), diagnoseCard(again.id));
    await ctx.pressCard(`${ID}'s second OK card`, (c) => c.id === again.id);
    const after2 = ctx.appLog();
    if (!after2.includes(`sealed: answer accepted for ${again.id}`)) fail(`the second OK card's Approve wasn't taken: ${after2.split("\n").filter((l) => l.includes("sealed:") && l.includes(again.id)).slice(-4).join(" | ").slice(0, 400)}`);
    if (new RegExp(`sealed: press on ${again.id} \\S+ in moss/island#island`).test(after2)) fail("the second OK card was pressed on the island");
    await until(`${ID} running again`, 60_000, async () => ((await stateOf()) === "running" ? true : undefined));
    lines.push("no window focused (visible, not focused): the next one waited in the window, and its Approve was taken there once it was in front");
    return lines.join("; ");
  } finally {
    front(false);
    // Whatever happened, the fixture goes (its removal card answered over RPC).
    if ((await stateOf()) !== undefined) {
      const r = await rpc.request<{ card?: string }>("plugin.remove", { id: ID }).catch(() => undefined);
      if (r?.card !== undefined) await ctx.approveCard(r.card).catch(() => undefined);
    }
  }
}
