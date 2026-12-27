// A connector's page (MCP Apps) in a conversation of MOSS Code, in a real window photographed off the runner's screen: the page lies over the window in a
// view of its own, so no picture of the window alone has it. Run by `.github/workflows/pictures-code.yml` (page_only) through scripts/acceptance/ui-probe.ts
// with PROBE_REAL_WINDOW=1, which only a GitHub-hosted Mac takes. The connector is the acceptance run's own (scripts/acceptance/mcp-app-fixture.ts).
//
// It fails when the page isn't where its place is, isn't told the theme or its larger place, when a press of the mouse in it isn't taken for one, or when
// MOSS started again and the page or what was written in it is gone. All words are invented.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { mcpAppFixture } from "../../../scripts/acceptance/mcp-app-fixture";
import { sendInWindow } from "../../../scripts/acceptance/mcp-apps-step";
import { toCodingSession } from "../../../scripts/acceptance/ui-steps";

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`page: ${line}`);
interface Card { id: string; kind: string; hash: string; session?: string; pluginId?: string; options: { id: string; kind: string; remember?: string }[] }
interface Again { stopEngine(): Promise<void>; crashEngine(): Promise<void>; startEngine(): Promise<MossClient>; closeApp(quit: (p: { kill(signal?: string): boolean }) => void): Promise<boolean>; openApp(): Promise<{ cdp: Cdp; rpc: MossClient }> }
interface Box { x: number; y: number; w: number; h: number }

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`);
    await sleep(400);
  }
}

export async function run(ctx: { cdp: Cdp; rpc: MossClient; root: string; dummyKey: string; fake: { requests: { toolResult?: { text: string } }[] }; again: Again }): Promise<void> {
  let { cdp, rpc } = ctx;
  mkdirSync(OUT, { recursive: true });
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => { say(`${ok ? "yes" : "NO"}: ${what}`); if (!ok) problems.push(what); };
  const app = mcpAppFixture({ name: "Tracker", tools: "app" });
  let screen: { kill(): void } | undefined;
  try {
    const doc = async (selector: string) => {
      for (const d of await cdp.documents()) if ((await cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false)) === true) return d;
      return undefined;
    };
    const press = async (what: string, selector: string, text?: string, ms = 20_000) => {
      const at = await until(what, ms, async () => {
        for (const d of await cdp.documents()) { const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined); if (c !== undefined) return { d, c }; }
        return undefined;
      });
      await cdp.click(at.d.session, at.c.x, at.c.y);
      await sleep(400);
    };
    /** Where a document stands on the screen: its frame in the one above it, up to its window. */
    const origin = async (d: { session: string; url: string }): Promise<{ x: number; y: number }> => {
      for (const up of await cdp.documents()) {
        if (up.session === d.session) continue;
        const f = (await cdp.evaluate(up.session, `(() => { const f = [...document.querySelectorAll('iframe')].find((e) => e.src === ${JSON.stringify(d.url)}); if (!f) return null; const b = f.getBoundingClientRect(); return b.width > 0 ? { x: b.x + f.clientLeft, y: b.y + f.clientTop } : null; })()`).catch(() => null)) as { x: number; y: number } | null;
        if (f !== null) { const o = await origin(up); return { x: o.x + f.x, y: o.y + f.y }; }
      }
      return (await cdp.evaluate(d.session, "({ x: window.screenX, y: window.screenY + window.outerHeight - innerHeight })")) as { x: number; y: number };
    };
    /** A press of the runner's own mouse. */
    const mouse = async (what: string, x: number, y: number): Promise<void> => {
      const p = Bun.spawn([process.env.MOUSE_PRESS!, String(x), String(y)], { stdout: "pipe", stderr: "pipe" });
      say(`mouse, ${what}: ${(await new Response(p.stdout).text()).trim()}`);
      await p.exited;
      await sleep(1_200);
    };
    const mouseOn = async (what: string, d: { session: string; url: string }, selector: string): Promise<boolean> => {
      const b = (await cdp.evaluate(d.session, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return b.width > 0 ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; })()`).catch(() => null)) as { x: number; y: number } | null;
      if (b === null) return false;
      const o = await origin(d);
      await mouse(what, o.x + b.x, o.y + b.y);
      return true;
    };
    /** The yes to a card, pressed where it is drawn. */
    const approveCard = async (id: string): Promise<void> => {
      const card = (await rpc.request<{ cards: Card[] }>("card.list", {})).cards.find((c) => c.id === id), option = card?.options.find((o) => o.kind === "approve" && o.remember !== "always");
      if (card === undefined || option === undefined) return;
      const gone = async () => !(await rpc.request<{ cards: Card[] }>("card.list", {})).cards.some((c) => c.id === id);
      for (let tries = 0; tries < 4 && !(await gone()); tries++) {
        await sleep(1_500);
        for (const d of (await cdp.documents()).filter((x) => x.url.startsWith(`moss-sealed://card/${encodeURIComponent(id)}/`) || x.url.startsWith("moss-sealed://"))) {
          if (await mouseOn(`yes to the ${card.kind} card`, d, `button[data-option=${JSON.stringify(option.id)}]`) && await gone()) return;
        }
      }
      if (!(await gone())) say(`the ${card.kind} card wasn't answered; sealed documents: ${(await cdp.documents()).filter((x) => x.url.startsWith("moss-sealed://")).map((x) => x.url.slice(0, 80)).join(" | ")}`);
    };
    await until("the window", 120_000, () => doc(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    if (await doc("[data-moss-welcome=skip]") !== undefined) await press("Skip for now", "[data-moss-welcome=skip]");
    const plugin = "moss/model-anthropic";
    const auth = await until("the provider's sign-ins", 90_000, async () => await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined));
    await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
    const added = await rpc.request<{ id: string; card?: string }>("plugin.install", { source: { from: "wrap", kind: "mcp-url", value: app.url } }, 60_000);
    const ok = await until("the connector's OK card", 30_000, async () => (await rpc.request<{ cards: Card[] }>("card.list", {})).cards.find((c) => c.kind === "plugin-ok" && (c.id === added.card || c.pluginId === added.id)));
    await approveCard(ok.id);
    await until("the connector on", 60_000, async () => (["running", "enabled"].includes((await rpc.request<{ plugin?: { state?: string } }>("plugin.get", { id: added.id }).catch(() => undefined))?.plugin?.state ?? "") ? true : undefined));
    await until("its tools listed", 60_000, async () => (app.seen.includes("tools/list") ? true : undefined));
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    mkdirSync(join(ctx.root, "user", "work"), { recursive: true });
    const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work`, model: "anthropic/claude-opus-5-5", prompt: "The list is empty after a search. Please write that up." }, 60_000)).session;
    await sleep(6_000);
    await toCodingSession(cdp, id, press);
    const answer = () => ctx.fake.requests.map((r) => r.toolResult?.text ?? "").find((t) => t.includes("acc-issue-"));
    await sendInWindow({ cdp, rpc, approveCard }, id, "ACCEPTANCE-CALL Issue {}", "Issue", () => answer() !== undefined, async (d, selector) => {
      const at = (await cdp.documents()).find((x) => x.session === d.session)!;
      // (A window that isn't in front takes the first press as the one that brings it there.)
      for (let tries = 0; tries < 3 && (await cdp.evaluate(at.session, "document.querySelector('.cl-composer textarea')?.value !== ''").catch(() => false)) === true; tries++) await mouseOn("Send", at, selector);
    });
    check(answer()!.includes("acc-issue-form"), `asked for in the window, the connector offered its form ("${answer()!.slice(0, 60)}")`);

    // The page's own document, and where the conversation gives it its place.
    const form = () => until("the form", 60_000, async () => { for (const d of await cdp.documents()) if (d.url.startsWith("moss-app://") && (await cdp.evaluate(d.session, "!!document.querySelector('#title')").catch(() => false)) === true) return d; return undefined; });
    const conversation = () => until("the conversation", 30_000, () => doc(".cl-conv__column"));
    const box = async (selector: string, d?: { session: string }): Promise<Box | null> =>
      (await cdp.evaluate((d ?? await conversation()).session, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`)) as Box | null;
    const at = async (d: { session: string }): Promise<Box> => (await cdp.evaluate(d.session, "({ x: window.screenX, y: window.screenY, w: innerWidth, h: innerHeight })")) as Box;
    /** The view has the size of its place, and stands on it. */
    const inPlace = async (name: string, selector: string) => {
      const [place, view, window] = [await box(selector), await at(await form()), await at(await conversation())];
      say(`${name}: place ${JSON.stringify(place)}, view ${JSON.stringify(view)}, window ${JSON.stringify(window)}`);
      check(place !== null && Math.abs(place.w - view.w) <= 1 && Math.abs(place.h - view.h) <= 1, `${name}: the page has the size of its place`);
    };
    // The runner's default screen is only 1024 points wide. Use the same laptop display as the full-window pictures.
    const laptop = async () => {
      if (process.env.RUNNER_ENVIRONMENT !== "github-hosted") return;
      if (!screen) {
        spawnSync("osascript", ["-e", 'tell application "System Events" to set autohide of dock preferences to true'], { timeout: 10_000 });
        const tool = join(ctx.root, "page-screen");
        const built = spawnSync("clang", ["-fobjc-arc", "-framework", "Cocoa", join(import.meta.dir, "pictures-screen.m"), "-o", tool]);
        if (built.status !== 0) throw new Error("couldn't build the runner's display helper");
        const display = Bun.spawn([tool], { stdout: "pipe", stderr: "inherit" });
        screen = display;
        const reader = display.stdout.getReader();
        let log = "";
        while (!log.includes("READY")) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error("the runner's display didn't start");
          log += new TextDecoder().decode(chunk.value);
        }
      }
      const placed = spawnSync("osascript", ["-e", `tell application "System Events" to tell (first process whose name is "Electron")
        set frontmost to true
        set position of window 1 to {0, 33}
        set size of window 1 to {1512, 949}
      end tell`], { timeout: 30_000 });
      if (placed.status !== 0) throw new Error("couldn't size the window");
      await sleep(1_500);
    };
    const photograph = async (name: string): Promise<void> => {
      const p = Bun.spawn(["screencapture", "-x", "-t", "png", ...(screen ? ["-R0,33,1512,949"] : []), join(OUT, `${name}.png`)], { stdout: "ignore", stderr: "pipe" });
      if ((await p.exited) !== 0) throw new Error("the screen couldn't be photographed");
      say(`pictured ${name}`);
    };
    const reports = () => app.reports().filter((r) => r.startsWith("issue "));
    const both = async (name: string): Promise<void> => {
      for (const scheme of ["dark", "light"] as const) {
        await rpc.request("ui.set", { patch: { appearance: scheme } });
        await sleep(2_500);
        const shows = await cdp.evaluate((await form()).session, "document.documentElement.style.colorScheme");
        check(shows === scheme, `${name}: the page is ${scheme} with the window (it is ${String(shows)})`);
        const ink = await cdp.evaluate((await form()).session, "document.documentElement.style.getPropertyValue('--color-text-primary')");
        check(typeof ink === "string" && ink.length > 0, `${name}: the page received the window's text colour in ${scheme}`);
        await photograph(`${name}-${scheme}`);
      }
    };
    /** A press of the runner's own mouse on something in the page. */
    const pressInPage = async (selector: string): Promise<void> => {
      const window = await at(await conversation()), place = (await box(".cl-conv-page__place")) ?? (await box("[data-moss-app-view]"))!, b = (await box(selector, await form()))!;
      await mouse(`${selector} in the page`, window.x + place.x + b.x + b.w / 2, window.y + place.y + b.y + b.h / 2);
    };
    const size = async (width: number, height: number): Promise<void> => {
      const root = await until("the window's root page", 20_000, async () => (await cdp.documents()).find((d) => d.url === "moss-core://app/"));
      await cdp.evaluate(root.session, `(() => { window.resizeTo(${width}, ${height}); return true; })()`).catch((e: unknown) => say(`the window wasn't resized: ${e instanceof Error ? e.message : String(e)}`));
      await sleep(2_000);
      say(`window now ${JSON.stringify(await at(await conversation()))}`);
    };

    await sleep(3_000);
    await laptop();
    await inPlace("in the conversation", "[data-moss-app-view]");
    await both("inline");
    const dialogPictures = async (action: string, button: string, report: string): Promise<void> => {
      for (const scheme of ["dark", "light"] as const) {
        await rpc.request("ui.set", { patch: { appearance: scheme } });
        await sleep(2_500);
        const count = reports().filter((r) => r.includes(report)).length;
        await pressInPage(button);
        const name = `${action}-${scheme}`;
        // The native sheet is outside the document. Capture and check the same frame before pressing Escape.
        await until(`the ${action} sheet visible in ${scheme}`, 15_000, async () => {
          await photograph(name);
          const sheet = Bun.spawn([process.env.MOUSE_PRESS!, "sheet", join(OUT, name + ".png"), action], { stdout: "ignore", stderr: "inherit" });
          return await sheet.exited === 0 ? true : undefined;
        });
        const escape = Bun.spawn([process.env.MOUSE_PRESS!, "escape"], { stdout: "ignore", stderr: "pipe" });
        if (await escape.exited !== 0) throw new Error("couldn't close the dialog");
        await until(`the ${action} dialog cancelled`, 15_000, async () => reports().filter((r) => r.includes(report)).length > count ? true : undefined);
      }
    };
    await dialogPictures("save", "#save", "save cancelled=true");
    await dialogPictures("ask", "#ask", "ask cancelled=true");
    await cdp.evaluate((await form()).session, "(() => { const e = document.getElementById('title'); e.value = 'The list stays empty after a search'; e.dispatchEvent(new Event('change')); return true; })()");
    await until("the draft kept", 20_000, async () => (reports().some((r) => r.includes("draft kept=true told=true")) ? true : undefined)).then(() => check(true, "the page kept its draft, and the agent will be told of it"), () => check(false, `the page kept its draft (${reports().at(-1) ?? "nothing said"})`));
    await size(700, 700);
    await inPlace("narrow", "[data-moss-app-view]");
    await both("narrow");
    await size(1024, 700);

    await pressInPage("#more");
    if (await box(".cl-conv-page") === null) { check(false, "a press of the mouse on the page's own button showed it larger"); await press("Show it larger", ".cl-conv-app__bar button"); await sleep(1_500); } else check(true, "a press of the mouse on the page's own button showed it larger");
    await inPlace("larger", ".cl-conv-page__place");
    // The window's own bar stays over it: its tab can be pressed.
    check((await cdp.evaluate((await conversation()).session, `(() => { const b = document.querySelector('.cl-window__bar'); if (!b) return false; const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return e !== null && b.contains(e); })()`)) === true, "the window's own bar stays over the larger page");
    check(reports().some((r) => r.includes('"mode":"fullscreen"')), "the page knows it is in its larger place");
    await both("larger");
    await pressInPage("#go");
    const card = await until("the card of the page's call", 30_000, async () => (await rpc.request<{ cards: Card[] }>("card.list", {})).cards.find((c) => c.session === id)).catch(() => undefined);
    check(card !== undefined, "the page's button raised a card");
    if (card !== undefined) {
      await sleep(2_000);
      const stack = await box(".cl-conv__stack"), place = await box(".cl-conv-page__place");
      check(stack !== null && place !== null && place.y + place.h <= stack.y + 1, `the page ends above the card (${JSON.stringify({ stack, place })})`);
      await photograph("larger-card-light");
      await approveCard(card.id);
      await until("the page's word that it ran", 30_000, async () => (reports().some((r) => r.includes("created acc-refresh-done")) ? true : undefined)).then(() => check(true, "after the yes it ran, and the page was told"), () => check(false, "after the yes it ran, and the page was told"));
    }
    await press("back to the conversation", ".cl-conv-page__bar button");
    await sleep(1_500);
    await inPlace("back in the conversation", "[data-moss-app-view]");

    // The connector also advertises its form in the session panel. The page itself reports its start.
    const before = app.seen.filter((m) => m === "tools/call:Issue").length;
    const started = reports().filter((r) => r.startsWith("issue start")).length;
    await laptop();
    if (!await doc(".cl-session__connector")) await press("the session panel", "button.cl-panel-toggle[aria-label=Session]");
    const section = '[data-section="connectors"]';
    await until("the connectors section", 20_000, () => doc(section));
    if (!await doc(".cl-session__entry") && await doc(section + " .cl-session__more")) await press("all connectors", section + " .cl-session__more");
    const panel = await until("the direct page button", 20_000, () => doc(".cl-session__entry"));
    await cdp.evaluate(panel.session, "document.querySelector('.cl-session__entry').scrollIntoView({block:'center'})");
    await both("connectors");
    await press("open the form", ".cl-session__entry", "Issue");
    await until("the form in the panel", 30_000, async () => reports().filter((r) => r.startsWith("issue start")).length > started ? true : undefined);
    check(app.seen.filter((m) => m === "tools/call:Issue").length === before, "the page opened from Connectors without calling its tool");
    await both("direct");
    await press("close the form", ".cl-session--page button");
    await press("close the session panel", "button.cl-panel-toggle[aria-label=Session]");

    // MOSS closed and opened again: nothing is left of the page but what was kept of it.
    const calls = app.seen.filter((m) => m === "tools/call:Issue").length, said = app.reports().length;
    const starts = app.seen.filter((m) => m === "initialize").length;
    await ctx.again.closeApp((p) => p.kill("SIGTERM"));
    await ctx.again.stopEngine();
    ({ cdp, rpc } = await ctx.again.openApp());
    await until("the window again", 120_000, () => doc(".cl-window, .cl-sidebar"));
    await sleep(4_000);
    await toCodingSession(cdp, id, press);
    const title = await form().then(async (d) => { await sleep(4_000); return cdp.evaluate(d.session, "document.getElementById('title').value"); }, () => undefined);
    check(title === "The list stays empty after a search", `after MOSS started again the page shows, with what was written in it (${JSON.stringify(title)})`);
    check(app.seen.filter((m) => m === "tools/call:Issue").length === calls, "and its tool wasn't called again");
    say(`after the start it said: ${app.reports().slice(said).join(" | ").slice(0, 400)}`);
    check(app.seen.filter((m) => m === "initialize").length > starts, "and the engine really was a new one (it said hello to the connector again)");
    await photograph("again-light");
    await pressInPage("#go");
    const later = await until("the card of the page's call after the start", 30_000, async () => (await rpc.request<{ cards: Card[] }>("card.list", {})).cards.find((c) => c.session === id)).catch(() => undefined);
    // (Its yes can't be pressed here: this test app's stand-in keychain gives it another answer key at each start, which the engine rightly doesn't take.
    // scripts/acceptance/page-there-step.ts has the call run after a start.)
    check(later !== undefined, "its button works after the start too: it raised its card");
  } catch (err) {
    await Bun.spawn(["screencapture", "-x", "-t", "png", join(OUT, "zz-failed.png")]).exited;
    say(`it said: ${app.reports().join(" | ").slice(-1_200)}; its server was asked ${app.seen.slice(-20).join(", ")}`);
    throw err;
  } finally {
    screen?.kill();
    app.stop();
  }
  if (problems.length > 0) throw new Error(problems.join("; "));
}
