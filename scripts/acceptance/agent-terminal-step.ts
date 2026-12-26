// A terminal a coding session's agent opens, in MOSS Code's real window: the panel stays closed and its button wears a sign, the
// person's box keeps the focus, the quiet line in the conversation leads to the tab, the person answers the program there with their own
// keys, and the agent reads what came out. Then a page the agent puts beside the conversation, in the built-in browser. Then one outside the sandbox where the session asks: the card has the exact line, and a no
// runs nothing. Last, a session the agent proposes: its card stays in the conversation, and Start begins it, once, in the person's list.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { picture } from "./code-voice-step";
import { fail, sleep, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";
import { marksAtRest } from "./marks-at-rest";
import { readPng } from "./ui-steps";

export const AGENT_TERMINAL_STEP = "a terminal a coding session's agent opened: the closed panel keeps shut and wears a sign, the line in the conversation leads to the tab, the person's answer typed there reaches the program and the agent reads the result; outside the sandbox the card shows the exact line and a no runs nothing";

const ASK = "ACCEPTANCE-TAG-COLOUR";
const TITLE = "Colour";
const PROPOSED = "Tests for the checkout";
/** Asks one thing, says it back, then goes on, as a dev server does. */
const PROGRAM = process.platform === "win32"
  ? "Write-Output 'Which colour?'; $c = [Console]::In.ReadLine(); Write-Output \"painted it $c\"; Set-Content -Path colour.txt -Value $c; Start-Sleep -Seconds 120"
  : "printf 'Which colour? '; read c; echo \"painted it $c\"; echo \"$c\" > colour.txt; sleep 120";
const OUTSIDE = "echo outside-the-sandbox";

/** The band the page paints: no colour of MOSS's own, in either look. */
export const BAND = [32, 140, 96] as const;
const PAGE = `<!doctype html><title>The shop</title><body style="margin:0;background:#fff;color:#111;font:16px system-ui"><div style="height:160px;background:rgb(${BAND.join(",")})"></div><div style="padding:24px 40px"><h1>The shop</h1><p>Three lamps and a chair.</p></div></body>`;

interface Tab { id: string; title: string; running: boolean }
interface Seen { id: string; status?: string; terminals?: Tab[] }

export async function agentTerminalStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  let session: string | undefined, proposed: string | undefined, site: ReturnType<typeof Bun.serve> | undefined;
  const view = async (): Promise<Seen> => (await rpc.request<{ session: Seen }>("session.get", { id: session })).session;
  /** What each document of the window answers to `js`, those that answer nothing left out. */
  const seen = async (js: string): Promise<{ doc: string; says: string }[]> => (await Promise.all((await treeDocs(cdp)).map(async (d) => ({ doc: d.session, says: String((await cdp.evaluate(d.session, js).catch(() => undefined)) ?? "") })))).filter((x) => x.says !== "" && x.says !== "false");
  const there = (what: string, selector: string) => until(what, 30_000, async () => (await seen(`document.querySelector(${JSON.stringify(selector)}) !== null`))[0], async () => (await seen("document.querySelector('.cl-window')?.innerText.slice(0, 600) ?? ''")).map((x) => x.says).join(" | "));
  const press = async (what: string, selector: string, text?: string): Promise<string> => {
    const at = await until(what, 30_000, async () => {
      for (const d of await treeDocs(cdp)) {
        const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined);
        if (c !== undefined) return { doc: d.session, ...c };
      }
      return undefined;
    });
    await cdp.click(at.doc, at.x, at.y);
    return at.doc;
  };
  const screen = async () => (await seen("document.querySelector('.cl-term__screen')?.innerText ?? ''")).map((x) => x.says).join(" | ");
  /** The names of the panel's tabs, or of the one in front. In a narrow window the row draws a tab as its icon: its name is then the button's label. */
  const tabNames = async (which = " [role=tab]") => (await seen(`[...document.querySelectorAll(${JSON.stringify(`[data-panel-tab]${which}`)})].map((t) => t.getAttribute('aria-label') ?? t.textContent).join(', ')`)).map((x) => x.says).join(" | ");
  const idle = () => until("the session at rest", 90_000, async () => ((await view()).status === "idle" ? true : undefined));
  const say = (text: string) => rpc.request("session.send", { id: session, message: { text, clientMessageId: crypto.randomUUID() } });

  try {
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
    const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model ?? fail("Alpha has no model to give the session");
    mkdirSync(join(ctx.userHome, "agent-terminal"), { recursive: true });
    session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/agent-terminal`, model, prompt: ASK }, 30_000)).session;
    await idle();
    await press("the session's row", `[data-session=${JSON.stringify(session)}]`);
    await there("the session's conversation", ".cl-agent-tab[data-place=main] .cl-composer textarea");
    const box = await press("the box", ".cl-agent-tab[data-place=main] .cl-composer textarea");
    await cdp.send("Input.insertText", { text: "While it works I write" }, box);

    // (Its program there is a PowerShell line, which the reviewer reads, and this run has no model for one. On the others it is harmless.)
    if (process.platform === "win32") await rpc.request("session.setLevel", { id: session, level: "automatic", confirmed: true });
    await say(`ACCEPTANCE-CALL Terminal ${JSON.stringify({ do: "open", title: TITLE, command: PROGRAM })}`);
    const tab = await until("the agent's terminal in the engine", 90_000, async () => (await view()).terminals?.[0], async () => `the last answer: ${ctx.requests().at(-1)?.toolResult?.text ?? "none"}`);
    if (tab.title !== TITLE) fail(`the tab is called ${JSON.stringify(tab.title)}`);
    await there("the sign on the panel's button", "[data-panel-button][data-news]");
    if ((await seen("document.querySelector('.cl-window__panel') !== null")).length > 0) fail("the closed panel opened by itself");
    const focus = await seen("document.activeElement?.closest('.cl-composer') !== null && document.activeElement?.value === 'While it works I write'");
    if (focus.length === 0) fail("the person's box lost the focus or its words");
    await idle();
    await picture(ctx, "agent-terminal-closed");
    done.push("the agent opened a terminal; the panel stayed closed with a sign, and the box kept the focus and its words");

    await press("the line in the conversation", ".cl-conv-tools[data-kind=terminal] button", `Opened a terminal: ${TITLE}`);
    await until("the program's question on the tab", 30_000, async () => ((await screen()).includes("Which colour?") ? true : undefined), screen);
    if ((await seen("document.querySelector('[data-panel-button][data-news]') !== null")).length > 0) fail("the sign stayed after the tab was opened");
    await picture(ctx, "agent-terminal-asks");
    const doc = await press("the terminal", ".cl-term__screen");
    // One press of a person's reaches the app's own input and the page that has the focus. The harness's (`sendInputEvent`) stops at the window's
    // outer page, so its other half goes to the focused terminal once the app has seen the first (as in card-answers-step.ts).
    if (ctx.pressKey === undefined) fail("this run can't press a key in the window (no MOSS_TEST_KEY_FILE)");
    const key = async (name: string, dom: { key: string; code: string; windowsVirtualKeyCode: number; text: string }) => {
      const seenBy = () => ctx.appLog().split(`keys: pressed ${name} in the window`).length;
      const before = seenBy();
      ctx.pressKey!(name, []);
      await until(`the app seeing ${name} pressed`, 10_000, async () => (seenBy() > before ? true : undefined), screen);
      const { text, ...of } = dom;
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text, ...of }, doc);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...of }, doc);
    };
    let typed = "";
    for (const c of "green") {
      await key(c, { key: c, code: `Key${c.toUpperCase()}`, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0), text: c });
      typed += c;
      await until(`"${typed}" on the tab`, 10_000, async () => ((await screen()).replace(/\s+/g, " ").includes(`Which colour? ${typed}`) ? true : undefined), screen);
    }
    await key("Return", { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await until("the program's answer on the tab", 30_000, async () => ((await screen()).includes("painted it green") ? true : undefined), screen);
    // What it writes stands in the session's own folder, as what the session's Bash writes does.
    const file = join(ctx.userHome, "agent-terminal", "colour.txt");
    await until("the file the program wrote, in the session's folder", 15_000, async () => (existsSync(file) && readFileSync(file, "utf8").trim() === "green" ? true : undefined), screen);
    await picture(ctx, "agent-terminal-answered");
    done.push("its line led to the tab, and the person's answer typed there reached the program");

    const from = ctx.requests().length;
    await say(`ACCEPTANCE-CALL Terminal ${JSON.stringify({ do: "read", tab: tab.id })}`);
    await until("the agent's read of the tab", 90_000, () => ctx.requests().slice(from).find((r) => r.toolResult?.text.includes("painted it green")) !== undefined ? true : undefined, async () => ctx.requests().slice(from).map((r) => r.toolResult?.text.slice(0, 200) ?? "no result").join(" | "));
    await idle();
    if ((await view()).terminals?.[0]?.running !== true) fail("the terminal ended with the agent's turn");
    done.push("the agent read the result, and the program goes on after its turn");

    // The site it builds, beside the conversation: by the level, as its own page reading. The box keeps the focus.
    site = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });
    const url = `http://127.0.0.1:${site.port}/`;
    await rpc.request("session.setLevel", { id: session, level: "automatic", confirmed: true });
    const box2 = await press("the composer", ".cl-agent-tab[data-place=main] .cl-composer textarea");
    const wrote = async () => String(await cdp.evaluate(box2, "document.querySelector('.cl-agent-tab[data-place=main] .cl-composer textarea')?.value ?? ''"));
    const before = await wrote();
    // The press left the caret where it landed in the words; a person going on writes at their end.
    if ((await cdp.evaluate(box2, "(() => { const t = document.querySelector('.cl-agent-tab[data-place=main] .cl-composer textarea'); t?.setSelectionRange(t.value.length, t.value.length); return document.activeElement === t && t !== null; })()")) !== true) fail("the press on the composer did not give it the focus");
    await say(`ACCEPTANCE-CALL Panel ${JSON.stringify({ do: "show", what: "page", url })}`);
    // The person goes on writing while the page comes: every letter lands in the box. It comes beside the terminal they look at, with a sign.
    const signed = async () => (await seen("[...document.querySelectorAll('[data-panel-tab]')].some((t) => t.querySelector('.cl-panel-tabs__news') !== null)")).length > 0;
    let letters = "";
    for (let since = 0, i = 0; since < 5; i++) {
      if (i > 600) fail(`no tab with a sign came; the last answer: ${ctx.requests().at(-1)?.toolResult?.text.slice(0, 300) ?? "none"}`);
      const c = "abcdefghij"[i % 10]!;
      await cdp.send("Input.insertText", { text: c }, box2);
      letters += c;
      await sleep(100);
      if (await signed()) since++;
    }
    if ((await wrote()) !== before + letters) fail(`the box has ${JSON.stringify((await wrote()).slice(-80))}, not ${JSON.stringify(before)} and the ${letters.length} letters after it`);
    if (!(await screen()).includes("painted it green") || !(await tabNames(" [aria-selected=true]")).includes("Colour")) fail("the page took the place of the terminal the person looked at");
    await picture(ctx, "agent-page-beside");
    await press("the page's tab", "[data-panel-tab]:has(.cl-panel-tabs__news) [role=tab]");
    const address = async () => (await seen("document.querySelector('.cl-browser__address')?.value ?? ''")).map((x) => x.says).join(" | ");
    await until("the page's address in the panel", 60_000, async () => ((await address()).includes(url) ? true : undefined), async () => `the address line: ${await address()}`);
    await until("the page's title on its tab", 60_000, async () => ((await tabNames()).includes("The shop") ? true : undefined), () => tabNames());
    if (await signed()) fail("the sign stayed after the page was looked at");
    await idle();
    const drawn = await pageDrawn(ctx, url);
    done.push(`a page it showed came beside the terminal with a sign while every letter typed landed in the box, and opened in the panel's browser when pressed, where a person sees it (${drawn})`);

    await rpc.request("session.setLevel", { id: session, level: "ask" });
    await say(`ACCEPTANCE-CALL Terminal ${JSON.stringify({ do: "open", title: "Outside", command: OUTSIDE, outside: true })}`);
    const card = await until("the card for a terminal outside the sandbox", 90_000, async () => (await rpc.request<{ cards: { id: string; session?: string; fields?: { command?: { code?: string } } }[] }>("card.list", {})).cards.find((c) => c.session === session));
    if (card.fields?.command?.code !== OUTSIDE) fail(`the card's line is ${JSON.stringify(card.fields?.command?.code)}`);
    await picture(ctx, "agent-terminal-card");
    await ctx.denyCard(card.id);
    await idle();
    if ((await view()).terminals?.length !== 1) fail("a refused terminal was opened");
    done.push("outside the sandbox the card had the exact line, and a no opened nothing");

    await say(`ACCEPTANCE-CALL Sessions ${JSON.stringify({ do: "propose", title: PROPOSED, task: "Write the tests for the checkout.\nLeave the rest as it is." })}`);
    await there("the proposed session's card", ".cl-conv-proposal");
    await idle();
    await picture(ctx, "agent-proposal");
    const children = async () => (await rpc.request<{ sessions: { id: string; title?: string }[] }>("session.list", { kinds: ["coding"] })).sessions.filter((s) => s.title === PROPOSED);
    if ((await children()).length > 0) fail("the proposed session began by itself");
    await press("Start on the card", ".cl-conv-proposal button", "=Start");
    proposed = (await until("the session it became", 60_000, async () => (await children())[0])).id;
    await there("the row where the card was", ".cl-conv-started");
    await there("its row in the person's list", `[data-session=${JSON.stringify(proposed)}]`);
    if ((await seen("document.querySelector('.cl-conv-proposal') !== null")).length > 0) fail("the card stayed after the session began");
    if ((await children()).length !== 1) fail(`${(await children()).length} sessions began`);
    await picture(ctx, "agent-proposal-started");
    done.push("a session it proposed waited as a card, and Start began it once, with its row in the conversation and in the list");
    done.push(await marksAtRest(ctx));
    return done.join("; ");
  } catch (err) {
    return fail(`${err instanceof Error ? err.message : String(err)} (passed before it: ${done.join("; ") || "nothing"})`);
  } finally {
    void site?.stop(true);
    if (proposed !== undefined) await rpc.request("session.delete", { id: proposed, confirm: true }).catch(() => undefined);
    if (session !== undefined) await rpc.request("session.delete", { id: session, confirm: true }).catch(() => undefined);
    await toSessionTab(ctx).catch(() => undefined);
  }
}

/** What a person sees in the page's tab, light and dark: the page has its heading; the browser's view lies over the panel's frame, shown; and what that
 *  view has drawn holds the colour the page paints. The view is a layer of its own over the window, so DevTools' picture of the window leaves it out, and in
 *  a run whose window is drawn offscreen MOSS's own capture (`moss-core app screenshot`) can only say where it lies: the picture is laid together here, the
 *  view's drawing at the place the app gives it. The pictures go to the log, as `picture`'s. */
async function pageDrawn(ctx: ExampleCtx, url: string): Promise<string> {
  const { cdp } = ctx;
  const appCli = ctx.appCli ?? fail("this run has no `moss-core app` command");
  // (The tab is the app's or, with the background host, the host's.)
  const heading = async () => {
    for (const d of new Set([cdp, ctx.islandCdp ?? cdp])) {
      for (const f of await d.documents()) if (f.url === url) return String((await d.evaluate(f.session, "document.querySelector('h1')?.innerText ?? ''").catch(() => "")) ?? "");
    }
    return "no such page";
  };
  await until("the page's own heading", 30_000, async () => ((await heading()) === "The shop" ? true : undefined), async () => `it says ${JSON.stringify(await heading())}`);
  const frame = async () => {
    for (const d of await treeDocs(cdp)) {
      const at = await cdp.evaluate(d.session, "(() => { const f = document.querySelector('.cl-browser__frame'); if (!f) return ''; const r = f.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height, wide: innerWidth, waits: f.querySelector('.cl-browser__placeholder')?.innerText ?? '' }); })()").catch(() => "");
      if (typeof at === "string" && at !== "") return JSON.parse(at) as Box & { wide: number; waits: string };
    }
    return undefined;
  };
  /** The drawing of the browser's view: where in the view it stands, and its pixels. */
  const drawing = async () => {
    for (const f of await cdp.documents()) {
      if (!/viewport\.html$/.test(f.url)) continue;
      const at = await cdp.evaluate(f.session, "(() => { const c = document.getElementById('frame'); if (!c || c.width < 50) return ''; const r = c.getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, width: r.width, height: r.height, png: c.toDataURL('image/png').slice(22) }); })()").catch(() => "");
      if (typeof at === "string" && at !== "") { const { png, ...box } = JSON.parse(at) as Box & { png: string }; return { box, png: Buffer.from(png, "base64") }; }
    }
    return undefined;
  };
  const shares: string[] = [];
  try {
    for (const scheme of ctx.setAppearance !== undefined ? (["light", "dark"] as const) : (["light"] as const)) {
      ctx.setAppearance?.(scheme);
      await sleep(1_500);
      let last = "nothing read yet";
      const png = await until(`the page drawn in the panel, ${scheme}`, 40_000, async () => {
        const dir = mkdtempSync(join(ctx.root, "page-shot-"));
        const r = await appCli(["screenshot", "--window", "main", "--out", dir]);
        const at = await frame(), drew = await drawing();
        if (r.code !== 0 || at === undefined || drew === undefined) { last = `the screenshot ended ${r.code}, the panel's frame ${at === undefined ? "isn't there" : "is there"}, the browser's view has ${drew === undefined ? "drawn nothing" : "drawn"}`; return undefined; }
        const views = (JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))) as { windows: { views: { bounds: Box; visible: boolean }[] }[] }).windows[0]?.views ?? [];
        const view = views.find((v) => v.visible && (["x", "y", "width", "height"] as const).every((k) => Math.abs(v.bounds[k] - at[k]) <= 2));
        const share = shareOf(drew.png);
        last = `the browser's view ${view === undefined ? `isn't over the panel's frame (${JSON.stringify(at)}; the views: ${JSON.stringify(views).slice(0, 300)})` : "lies over the panel's frame"}; ${Math.round(share * 1000) / 10}% of its drawing (${Math.round(drew.box.width)}x${Math.round(drew.box.height)}) has the page's colour${at.waits === "" ? "" : `; the panel says ${JSON.stringify(at.waits.slice(0, 120))}`}`;
        if (view === undefined || at.waits !== "" || share < 0.1) return undefined;
        shares.push(`${scheme} ${Math.round(share * 100)}%`);
        return laidOver(readFileSync(join(dir, "main.png")), at.wide, drew.png, { ...drew.box, x: view.bounds.x + drew.box.x, y: view.bounds.y + drew.box.y });
      }, async () => last);
      const name = `agent-page-${scheme}.png`;
      console.error([`@@BEGIN code-voice ${name} ${png.length} ${createHash("sha256").update(png).digest("hex")}`, ...(png.toString("base64").match(/.{1,3000}/g) ?? []).map((l) => `@@D ${l}`), "", `@@END code-voice ${name}`].join("\n"));
    }
  } finally {
    ctx.setAppearance?.("system");
  }
  return `its heading read; the browser's view over the panel's frame, the page's own colour in what it drew: ${shares.join(", ")}`;
}

interface Box { x: number; y: number; width: number; height: number }

/** How much of a drawing has the page's band. (A display's own profile moves a colour a little.) */
export function shareOf(png: Buffer): number {
  const { rows, width, bpp } = readPng(png);
  let seen = 0, all = 0;
  for (let y = 0; y < rows.length; y += 4) for (let x = 0; x < width; x += 4) { all++; if (BAND.every((c, i) => Math.abs(rows[y]![x * bpp + i]! - c) <= 40)) seen++; }
  return all === 0 ? 0 : seen / all;
}

/** The window's picture with a drawing over it, at its place in the window (CSS pixels; the window is `wide` across). */
export function laidOver(window: Buffer, wide: number, top: Buffer, at: Box): Buffer {
  const under = readPng(window), over = readPng(top), scale = under.width / wide;
  const rows = under.rows.map((row, y) => {
    const out = Buffer.alloc(under.width * 3);
    const oy = Math.floor(((y + 0.5) / scale - at.y) / at.height * over.height);
    for (let x = 0; x < under.width; x++) {
      const ox = Math.floor(((x + 0.5) / scale - at.x) / at.width * over.width);
      const on = oy >= 0 && oy < over.height && ox >= 0 && ox < over.width;
      (on ? over.rows[oy]! : row).copy(out, x * 3, (on ? ox * over.bpp : x * under.bpp), (on ? ox * over.bpp : x * under.bpp) + 3);
    }
    return Buffer.concat([Buffer.from([0]), out]);
  });
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, "latin1"), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(under.width, 0);
  head.writeUInt32BE(under.height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([window.subarray(0, 8), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
