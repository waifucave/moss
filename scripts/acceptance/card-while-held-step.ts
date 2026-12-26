// A permission card that comes while the person holds something in a panel that fills the window, in a real window: what they hold stays under the
// pointer and the panel stays as it is until they let go; then the split comes with the card, and the panel fills the window again once it is
// answered. Once with words being chosen in the panel's terminal (a plugin's frame), once with a box dragged on a page of its browser (the view the
// app lays over the window). The presses are trusted input in the document they land in, as a person's.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { picture } from "./code-voice-step";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const CARD_WHILE_HELD_STEP = "a card that comes while the person drags in a panel that fills the window: the panel and what they hold stay as they are until they let go, in the terminal and on a page of the browser; then the card stands beside the panel, and the panel fills the window again once it is answered; a page closed while it is held keeps no card out of sight";

const TITLE = "The list";
const PROGRAM = process.platform === "win32"
  ? "1..12 | ForEach-Object { Write-Output \"line $_ of the list to choose from\" }; Start-Sleep -Seconds 600"
  : "for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo \"line $i of the list to choose from\"; done; sleep 600";
/** A box that goes with the pointer while it is held, and says where the pointer is on the page. */
const PAGE = `<!doctype html><title>The board</title><body style="margin:0;height:100vh;background:#fff;color:#111;font:16px system-ui;user-select:none"><p id="at" style="padding:12px 16px;margin:0">free</p><div id="box" style="position:absolute;width:96px;height:96px;margin:-48px 0 0 -48px;border-radius:12px;background:#b9832f;left:300px;top:260px"></div><script>
let held = false; const box = document.getElementById("box"), at = document.getElementById("at");
const go = (e) => { box.style.left = e.clientX + "px"; box.style.top = e.clientY + "px"; at.textContent = "held at " + e.clientX + "," + e.clientY; };
addEventListener("mousedown", (e) => { held = true; go(e); });
addEventListener("mousemove", (e) => { if (held) go(e); });
addEventListener("mouseup", () => { held = false; at.textContent = "free"; });
</script>`;

interface Tab { id: string }
interface Seen { status?: string; terminals?: Tab[] }

export async function cardWhileHeldStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined, site: ReturnType<typeof Bun.serve> | undefined, held: { doc: string; x: number; y: number } | undefined;
  const view = async (): Promise<Seen> => (await rpc.request<{ session: Seen }>("session.get", { id: session })).session;
  const idle = () => until("the session at rest", 90_000, async () => ((await view()).status === "idle" ? true : undefined));
  const say = (text: string) => rpc.request("session.send", { id: session, message: { text, clientMessageId: randomUUID() } }, 30_000);
  const inTree = async (js: string): Promise<boolean> => (await Promise.all((await treeDocs(cdp)).map((d) => cdp.evaluate(d.session, js).catch(() => undefined)))).some((v) => v === true);
  const full = () => inTree("document.querySelector('[data-panel-full]') !== null");
  const press = async (what: string, selector: string, text?: string): Promise<void> => {
    const at = await until(what, 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    });
    await cdp.click(at.doc, at.x, at.y);
  };
  const mouse = async (type: "mouseMoved" | "mousePressed" | "mouseReleased", doc: string, x: number, y: number, buttons: 0 | 1): Promise<void> => {
    await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && buttons === 0 ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, doc);
    held = buttons === 1 ? { doc, x, y } : undefined;
  };
  /** Has the agent ask for one command: its card, as the engine lists it. */
  const askCard = async (): Promise<{ id: string }> => {
    await say(`ACCEPTANCE-CALLS ${JSON.stringify([{ tool: "Bash", input: { command: `touch note-${randomUUID().slice(0, 8)}.txt`, description: "Keep a note" } }])}`);
    return until("the card", 90_000, async () => (await rpc.request<{ cards: { id: string; session?: string }[] }>("card.list", {})).cards.find((c) => c.session === session));
  };
  /** The split has come, with the card's own buttons in the window. */
  const cardShown = async (when: string, id: string): Promise<void> => {
    await until(`the split with the card, ${when}`, 10_000, async () => ((await full()) ? undefined : true));
    await until("the card's own buttons in the window", 30_000, async () => ((await cdp.documents()).some((d) => d.url.startsWith(`moss-sealed://card/${encodeURIComponent(id)}/`)) ? true : undefined));
  };
  /** Takes hold at `from`, drags to `to`, and has a card come meanwhile; `where` says what is held and where it is, the same as long as nothing moved. */
  const cardMeanwhile = async (what: string, doc: string, from: { x: number; y: number }, to: { x: number; y: number }, where: () => Promise<string>): Promise<void> => {
    await mouse("mouseMoved", doc, from.x, from.y, 0);
    await mouse("mousePressed", doc, from.x, from.y, 1);
    for (let i = 1; i <= 10; i++) { await sleep(40); await mouse("mouseMoved", doc, from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10, 1); }
    let before = "";
    // (Read until two looks agree: a page draws a moment after the pointer.)
    await until(`${what} held`, 10_000, async () => { const now = await where(), same = now !== "" && now === before; before = now; return same ? true : undefined; }, async () => `it says ${JSON.stringify(before)}`);
    const card = await askCard();
    // They go on holding it, a little to and fro: the window had the card long since.
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      await mouse("mouseMoved", doc, to.x + (i % 2 === 0 ? 3 : 0), to.y, 1);
      if (!(await full())) { await picture(ctx, `card-while-held-${what.split(" ")[0]}-moved`); fail(`the card moved the panel from under the pointer while ${what} was held`); }
    }
    await until(`${what} still held where it was`, 10_000, async () => { const w = await where(); return w === before ? true : undefined; }, async () => `it says ${JSON.stringify(await where())}, and said ${JSON.stringify(before)}`);
    await picture(ctx, `card-while-held-${what.split(" ")[0]}`);
    await mouse("mouseReleased", doc, to.x, to.y, 0);
    await cardShown("once they let go", card.id);
    await picture(ctx, `card-while-held-${what.split(" ")[0]}-let-go`);
    await ctx.denyCard(card.id);
    await idle();
    await until("the panel over the whole window again", 10_000, async () => ((await full()) ? true : undefined));
  };

  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    mkdirSync(join(ctx.userHome, "card-while-held"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/card-while-held`, model, prompt: "Say hello." }, 30_000)).session;
    await idle();
    await press("the session's row", `[data-session=${JSON.stringify(session)}]`);
    // (Its program there is a PowerShell line, which the reviewer reads, and this run has no model for one. On the others it is harmless.)
    if (process.platform === "win32") await rpc.request("session.setLevel", { id: session, level: "automatic", confirmed: true });
    await say(`ACCEPTANCE-CALL Terminal ${JSON.stringify({ do: "open", title: TITLE, command: PROGRAM })}`);
    await until("the agent's terminal in the engine", 90_000, async () => (await view()).terminals?.[0]);
    await idle();
    // From here its commands ask first. (A terminal would, too.)
    await rpc.request("session.setLevel", { id: session, level: "ask" });
    await press("the line in the conversation", ".cl-conv-tools[data-kind=terminal] button", `Opened a terminal: ${TITLE}`);
    const lines = await until("the list on the tab", 30_000, async () => {
      for (const d of await treeDocs(cdp)) if (String(await cdp.evaluate(d.session, "document.querySelector('.cl-term__screen')?.innerText ?? ''").catch(() => "")).includes("line 12 of the list")) return d.session;
      return undefined;
    });
    await press("the button that fills the window with the panel", "[data-panel-expand]");
    await until("the panel over the whole window", 10_000, async () => ((await full()) ? true : undefined));
    await sleep(500);
    const box = JSON.parse(String(await cdp.evaluate(lines, "(() => { const r = document.querySelector('.cl-term__screen').getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height }); })()"))) as { x: number; y: number; width: number; height: number };
    await cardMeanwhile("words in the terminal", lines, { x: box.x + 24, y: box.y + 24 }, { x: box.x + 160, y: box.y + 90 }, async () =>
      String(await cdp.evaluate(lines, "(() => { const r = document.querySelector('.cl-term__screen').getBoundingClientRect(); return getSelection().toString() === '' ? '' : [r.x, r.y, r.width].map(Math.round).join(); })()")));
    done.push("a card that came while words were chosen in the full panel's terminal moved nothing until the release, then stood beside it, and the panel filled the window again after the answer");

    site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
    const url = `http://127.0.0.1:${site.port}/`;
    await rpc.request("session.setLevel", { id: session, level: "automatic", confirmed: true });
    await say(`ACCEPTANCE-CALL Panel ${JSON.stringify({ do: "show", what: "page", url })}`);
    await press("the page's tab", "[data-panel-tab]:has(.cl-panel-tabs__news) [role=tab]");
    await idle();
    await rpc.request("session.setLevel", { id: session, level: "ask" });
    const board = async (): Promise<string> => {
      for (const d of new Set([cdp, ctx.islandCdp ?? cdp])) for (const f of await d.documents()) if (f.url === url) return String((await d.evaluate(f.session, "document.getElementById('at')?.textContent ?? ''").catch(() => "")) ?? "");
      return "no such page";
    };
    await until("the page", 60_000, async () => ((await board()) === "free" ? true : undefined), board);
    const drawn = await until("the browser's view with the page drawn", 30_000, async () => {
      for (const f of await cdp.documents()) {
        if (!/viewport\.html$/.test(f.url)) continue;
        const at = await cdp.evaluate(f.session, "(() => { const c = document.getElementById('frame'); return c && c.width > 50 && c.clientWidth > 400 ? JSON.stringify({ width: c.clientWidth, height: c.clientHeight }) : ''; })()").catch(() => "");
        if (typeof at === "string" && at !== "") return { doc: f.session, ...(JSON.parse(at) as { width: number; height: number }) };
      }
      return undefined;
    });
    await cardMeanwhile("page of the browser", drawn.doc, { x: 300, y: 260 }, { x: Math.round(drawn.width / 2), y: Math.round(drawn.height / 2) }, async () => { const at = await board(); return at.startsWith("held at") ? at : ""; });
    done.push("the same with a box dragged on a page of the browser: it stayed under the pointer");

    // The page goes while the box on it is held: nothing says the end of that press, and a card must not stay behind the panel for it.
    await mouse("mouseMoved", drawn.doc, 300, 260, 0);
    await mouse("mousePressed", drawn.doc, 300, 260, 1);
    await until("the box held", 10_000, async () => ((await board()).startsWith("held at") ? true : undefined), board);
    const page = (await rpc.request<{ tabs: { id: string; url?: string }[] }>("browser.tabs", { owner: { kind: "session", session } })).tabs.find((t) => t.url === url) ?? fail("the engine lists no tab of the page");
    await rpc.request("browser.close", { id: page.id }, 30_000);
    await until("the page gone", 30_000, async () => ((await board()) === "no such page" ? true : undefined), board);
    if (!(await full())) fail("the panel no longer filled the window once its page was closed");
    await cardShown("with the button still down on a page that is gone", (await askCard()).id);
    await picture(ctx, "card-while-held-page-gone");
    done.push("a page closed while it was held kept no card behind the panel");
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    if (held !== undefined) await mouse("mouseReleased", held.doc, held.x, held.y, 0).catch(() => undefined);
    void site?.stop(true);
    if (session !== undefined) await rpc.request("session.delete", { id: session, confirm: true }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}
