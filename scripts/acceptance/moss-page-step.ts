// MOSS: a connector's page (MCP Apps) a bot sends the person, on the whole path: a connector added by its address, the bot's call of its tool, the message the
// bot sends the page with (its id read from the tool's own answer, as a model reads it), MOSS's window with the page in a frame of its own, and a press in it.
import { mcpAppFixture, PRESS_WORDS } from "./mcp-app-fixture";
import type { MossClient } from "./client";
import type { MossUnitCtx, MossWindow } from "./moss-step";

export const MOSS_PAGE_STEP = "MOSS: a connector's page: the bot's call answers with the page's id, the bot sends it with a message, MOSS's window draws it under the message's words with the connector's name, as high as it says; by itself it can tell the bot nothing, after the person's press in it it can";

export interface PageUnit { x: MossUnitCtx; c: MossClient; w: MossWindow }

/** `turn`: a message the person sends in the bot's conversation, until a reply holds `reply`. `approve`: the new plugin's OK card pressed in MOSS. */
export async function mossPageRow(s: PageUnit, o: { turn(text: string, reply: string): Promise<unknown>; approve(card: string | undefined): Promise<void>; call(tool: string, input: Record<string, unknown>): string }): Promise<string> {
  const { x, c, w } = s, app = mcpAppFixture({ name: "acc-page", tools: "app" });
  let plugin: string | undefined;
  try {
    const installed = await c.request<{ id: string; card?: string }>("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: app.url } }, 60_000);
    plugin = installed.id;
    await o.approve(installed.card);
    await x.until("the connector's tools listed", 90_000, () => (app.seen.includes("tools/list") ? true : undefined), 300);
    // Its tools reach the bot's next turn once the engine has them: asked for in the engine's own list.
    await x.until("the engine to list Press", 60_000, async () => (JSON.stringify(await c.request("tool.permissions", {}).catch(() => "")).includes('"Press"') ? true : undefined), 500);
    let from = x.fake.requests.length;
    await o.turn(o.call("Press", {}), "acc-press-drawn");
    const answer = x.fake.requests.slice(from).map((r) => r.toolResult?.text ?? "").find((t) => t.includes("acc-press-drawn")) ?? "";
    const page = /page: "([^"]+)"/.exec(answer)?.[1] ?? x.fail(`the tool's answer names no page: "${answer.slice(0, 200)}"`);
    from = x.fake.requests.length;
    // (The newest page is the row's: the conversation may hold others.)
    const others = new Set((await w.cdp.documents()).map((d) => d.url));
    await o.turn(o.call("MessagePerson", { text: "Here is the page.", page }), "Here is the page.");
    const drawn = await w.waitFor<{ from: string; under: boolean; height: number }>("the page drawn under the bot's words", `(() => {
      const row = [...document.querySelectorAll("[data-message]")].filter((m) => m.querySelector(".mcp-page") !== null).at(-1), f = row && row.querySelector(".mcp-page__frame");
      return f && row.textContent.includes("Here is the page.") ? { from: row.querySelector(".mcp-page__from").textContent, under: row.textContent.includes("Here is the page."), height: f.clientHeight } : null;
    })()`, 30_000);
    // Its connector's name as the Plugins page has it, never the key its server goes by.
    const known = (await c.request<{ plugin?: { name?: string | { en: string } } }>("plugin.get", { id: installed.id })).plugin?.name, name = typeof known === "string" ? known : known?.en;
    if (name === undefined || drawn.from !== name) x.fail(`the page is said to be from "${drawn.from}", and its connector is called "${name}"`);
    if (!drawn.under) x.fail("the page isn't in the message it was sent with");
    const doc = await x.until("the page's own document", 30_000, async () => (await w.cdp.documents()).find((d) => d.url.startsWith("moss-page://") && !others.has(d.url)), 300);
    const says = () => w.cdp.evaluate(doc.session, "document.getElementById('t').textContent") as Promise<string>;
    await x.until("the page's word that it could tell nothing by itself", 20_000, async () => ((await says()) === "by itself refused" ? true : undefined), 200).catch(async () => x.fail(`with no press the page says "${await says()}"`));
    const high = await x.until("the page as high as it says", 10_000, async () => { const h = await w.eval<number>("[...document.querySelectorAll('.mcp-page__frame')].at(-1).clientHeight"); return h === 140 ? h : undefined; }, 200);
    const short = () => w.eval<number>("(() => { const m = document.querySelector('.messages'); return Math.round(m.scrollHeight - m.scrollTop - m.clientHeight); })()");
    await x.until("the conversation at its end, the page in sight", 10_000, async () => ((await short()) <= 8 ? true : undefined), 200).catch(async () => x.fail(`once the page has its height the conversation stands ${await short()} px above its end`));
    await w.eval("[...document.querySelectorAll('.mcp-page')].at(-1).scrollIntoView({ block: 'center' })");
    const go = await x.until("its button", 10_000, () => w.cdp.centerOf(doc.session, "#go"), 200);
    from = x.fake.requests.length;
    await w.cdp.click(doc.session, go.x, go.y);
    await x.until("the page's word that the bot was told", 20_000, async () => ((await says()) === "pressed told" ? true : undefined), 200).catch(async () => x.fail(`after the press the page says "${await says()}"`));
    await x.until("the bot to be told", 60_000, () => (x.fake.requests.slice(from).some((r) => JSON.stringify(r.body ?? "").includes(PRESS_WORDS)) ? true : undefined), 300);
    return `the bot's call named its page, sent with "Here is the page."; drawn under it from "${drawn.from}", ${high} px high as it said; by itself refused, after the press the bot was told`;
  } finally {
    if (plugin !== undefined) {
      const rm = await c.request<{ card?: string }>("plugin.remove", { id: plugin }).catch(() => undefined);
      if (rm?.card !== undefined) await w.pressApprove(rm.card).catch(() => undefined);
    }
    app.stop();
  }
}
