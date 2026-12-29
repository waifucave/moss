// MOSS Code where a pixel of its own is no pixel of the screen: on Windows with the screen at 100, 125 and 150 %, and on a Mac at the text sizes Small and
// Large. Real windows, photographed off a GitHub runner's screen: the conversation with the panel, three tabs in it, a web page, Settings, a card that
// waits, and a session in a window of its own. Run by .github/workflows/pictures-code.yml (`scale_only`) through scripts/acceptance/ui-probe.ts with
// PROBE_REAL_WINDOW=1. What a scene cuts off is said by name. All words are invented; the model is walk-model.ts's, which reaches nothing.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { sessionRowSelector, toCodingSession } from "../../../scripts/acceptance/ui-steps";
import { TEXT_FACTORS, TEXT_SIZE_KEY, TEXT_SIZE_PLUGIN, type TextSize } from "../src/main/text-size";
import { placeWindow } from "./real-window";
import { CUT } from "./text-size-scene";
import { startWalkModel, type Turn } from "./walk-model";

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const WINDOWS = process.platform === "win32";
/** The screen's own scale: a Mac runner's is 2 (pictures-screen.m). */
const SCALE = WINDOWS ? Number(process.env.SCREEN_SCALE ?? "100") / 100 : 2;
const J = JSON.stringify;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`scale: ${line}`);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`);
    await sleep(300);
  }
}

const ANSWER = [
  "**Most of the books are on their new shelves,** and the last two rooms go faster than the first. The atlases took the longest, since each of them had to be measured.", "",
  "| Room | Shelves | Open |", "| --- | --- | --- |", "| The hall | 12 | Monday |", "| The reading room | 31 | Wednesday |", "",
  "```ts", "export const total = (prices: number[]): number => prices.reduce((sum, p) => sum + p, 0);", "```", "",
  "1. the newspapers", "2. the letters from the mill, which are in two boxes without a year", "3. a shelf for the children",
].join("\n");
const PAGE = `<!doctype html><meta charset="utf-8"><title>Opening hours for the reading room</title><style>
body { margin: 0; font: 16px/1.5 system-ui; color: #1f2a26; background: #f6f4ee } header { padding: 28px; background: #d8e4dc; border-bottom: 1px solid #b9c9bf } h1 { margin: 0; font-size: 28px }
main { padding: 24px 28px; max-width: 640px } table { width: 100%; border-collapse: collapse } td { padding: 8px 0; border-bottom: 1px solid #d7d3c6 } button { font: inherit; padding: 8px 16px; border: 1px solid #56786a; border-radius: 6px; background: #fff }</style>
<header><h1>The reading room</h1>Opening hours, spring</header><main><p>The room is open on five days. The long table can be booked for a morning.</p>
<table><tr><td>Monday<td>10 to 18<tr><td>Wednesday<td>10 to 20<tr><td>Saturday<td>9 to 14</table><p><button onclick="document.title='Booked '+(++window.times)">Book the long table</button></p></main><script>window.times=0</script>`;

export async function run(ctx: { cdp: Cdp; rpc: MossClient; root: string; dummyKey: string; fake: { url: string; close(): void } }): Promise<void> {
  const { cdp, rpc } = ctx, problems: string[] = [], userHome = join(ctx.root, "user");
  mkdirSync(OUT, { recursive: true });

  // ---- A folder with changes in it, and what the model says.
  const dir = join(userHome, "work", "lantern");
  const file = (name: string, text: string) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); };
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=Studio", "-c", "user.email=studio@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  file("README.md", "# lantern\n\nThe shop's pages.\n");
  file("src/total.ts", "export const total = (prices: number[]): number => prices.reduce((sum, p) => sum + p, 0);\n");
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "Start lantern");
  file("README.md", "# lantern\n\nThe shop's pages, and when the reading room is open.\n\n- Monday, 10 to 18\n- Wednesday, 10 to 20\n");
  file("src/hours.ts", "export const hours = { monday: [10, 18], wednesday: [10, 20], saturday: [9, 14] };\n");
  const turns: Turn[] = [
    { phrase: "Put the books on their shelves", title: "Opening hours worked out for both floors", rounds: [{ text: ANSWER, pace: 0 }] },
    { phrase: "please throw the old reading lists away", title: "The old reading lists", rounds: [{ text: "They are in one folder, which can go as a whole.", calls: [{ tool: "Bash", input: { command: "rm -rf ~/old-reading-lists", description: "Delete the old reading lists" } }], pace: 0 }, { text: "They are gone.", pace: 0 }] },
  ];
  const port = Number(new URL(ctx.fake.url).port);
  ctx.fake.close();
  await sleep(500);
  const model = startWalkModel(port, () => turns, say);
  const site = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(PAGE, { headers: { "content-type": "text/html" } }) });

  // ---- The window that is looked at: the main one, or a session's own. Every document belongs to the page at the top of its frames.
  const topOf = (session: string): string => { let at = session; for (let up = cdp.frames.get(at)?.parent; up !== undefined && cdp.frames.has(up); up = cdp.frames.get(at)?.parent) at = up; return at; };
  let here: string | undefined;
  const docs = async () => (await cdp.documents()).filter((d) => here === undefined || topOf(d.session) === here);
  const doc = async (selector: string, text?: string) => {
    for (const d of await docs()) if ((await cdp.evaluate(d.session, `[...document.querySelectorAll(${J(selector)})].some((e) => ${text === undefined ? "true" : `(e.innerText || e.getAttribute('aria-label') || '').includes(${J(text)})`})`).catch(() => false)) === true) return d;
    return undefined;
  };
  const press = async (what: string, selector: string, text?: string, ms = 15_000) => {
    const at = await until(what, ms, async () => {
      for (const d of await docs()) { const c = await cdp.centerOf(d.session, selector, text).catch(() => undefined); if (c !== undefined) return { d, c }; }
      return undefined;
    });
    await cdp.click(at.d.session, at.c.x, at.c.y);
    await sleep(500);
  };
  const shell = async () => (await until("the window's page", 60_000, () => doc(".cl-window"))).session;
  const page = async <T>(js: string): Promise<T> => cdp.evaluate(await shell(), js) as Promise<T>;
  const key = async (name: string, code: number, modifiers = 0) => { const s = await shell(); for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: code, modifiers }, s); await sleep(350); };
  const away = async () => { const s = await shell(), c = await cdp.centerOf(s, ".cl-composer__box").catch(() => undefined); await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: c?.x ?? 400, y: c?.y ?? 300 }, s); await sleep(300); };
  const ps = (name: string, ...args: string[]) => {
    const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, name), ...args], { encoding: "utf8", timeout: 60_000 });
    if (r.status !== 0) throw new Error(`${name}: ${(r.stderr || r.stdout).slice(0, 300)}`);
    return r.stdout.trim();
  };

  let size: TextSize = "default", at = { w: 0, h: 0 };
  const setSize = async (to: TextSize) => {
    size = to;
    await rpc.request("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: to });
    await until(`the page at ${to}`, 15_000, async () => (Math.abs(await page<number>("devicePixelRatio") - SCALE * TEXT_FACTORS[to]) < 0.02 ? true : undefined))
      .catch(async (e) => problems.push(`${why(e)} (its scale is ${await page<number>("devicePixelRatio")}, not ${SCALE * TEXT_FACTORS[to]})`));
  };
  const usual = new Map<string, Set<string>>();
  const shoot = async (scene: string, ready: () => Promise<unknown>, looks: readonly ("dark" | "light")[] = ["dark", "light"]): Promise<void> => {
    for (const look of looks) {
      const name = [scene, ...(WINDOWS ? [`${SCALE * 100}`] : [at.w]), size, look].join("-");
      try {
        await rpc.request("ui.set", { patch: { appearance: look } });
        await until(`the window ${look}`, 15_000, async () => ((await page<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${look === "dark"}`)) ? true : undefined));
        await sleep(500);
        await ready();
        await sleep(1_200);
        const p = await page<{ x: number; y: number; w: number; h: number; s: number }>("({ x: screenX, y: screenY, w: outerWidth, h: outerHeight, s: devicePixelRatio })");
        const png = join(OUT, `${name}.png`);
        if (WINDOWS) ps("desktop-picture.ps1", "-Shot", png);
        else {
          const r = spawnSync("screencapture", ["-x", "-t", "png", `-R${p.x},${p.y},${p.w},${p.h}`, png], { encoding: "utf8" });
          if (r.status !== 0) throw new Error(`the screen couldn't be photographed: ${r.stderr.slice(0, 200)}`);
        }
        writeFileSync(join(OUT, `${name}.jpg`), await new Bun.Image(await Bun.file(png).arrayBuffer()).jpeg({ quality: 82 }).bytes());
        const cut = new Set<string>();
        for (const d of await docs()) if (/^moss-(core|plugin|sealed):/.test(d.url)) for (const c of await cdp.evaluate(d.session, CUT).catch(() => []) as string[]) cut.add(c);
        // What is cut at the first size drawn is as it always is there; what a size adds is worth a word.
        const was = usual.get(scene);
        if (was === undefined) usual.set(scene, cut);
        say(`${name}: ${J(p)}; ${was === undefined ? `cut there: ${[...cut].join(" ; ") || "nothing"}` : `more than at first: ${[...cut].filter((c) => !was.has(c)).join(" ; ") || "nothing"}`}`);
      } catch (e) { problems.push(`${name}: ${why(e)}`); say(`NOT PICTURED ${name}: ${why(e)}`); }
    }
  };
  const step = async (what: string, act: () => Promise<unknown>) => { try { await act(); } catch (e) { problems.push(`${what}: ${why(e)}`); say(`MISSED ${what}: ${why(e)}`); } };

  try {
    await until("the window", 120_000, () => doc(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
    if (await until("the setup guide", 30_000, () => doc("[data-moss-welcome=skip]")).catch(() => undefined) !== undefined) {
      await press("Skip for now", "[data-moss-welcome=skip]");
      // (Its page can be drawn a moment before it takes a press.)
      await until("the guide closed", 60_000, async () => {
        for (let i = 0; i < 10; i++) { if (await doc("[data-moss-welcome-step]") === undefined) return true; await sleep(500); }
        await press("Skip for now", "[data-moss-welcome=skip]", undefined, 1_000).catch(() => undefined);
        return undefined;
      });
    }
    here = topOf(await shell());
    const main = here;
    const plugin = "moss/model-anthropic";
    const auth = await until("the provider's sign-ins", 90_000, async () => await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined));
    await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
    const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
    const start = async (prompt: string) => (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work/lantern`, model: "anthropic/claude-opus-5-5", ...(prompt === "" ? {} : { prompt }) }, 60_000)).session;
    const ended = (id: string) => until("the turn's end", 120_000, async () => ((await rpc.request<{ events: { type?: string }[] }>("session.history", { id, limit: 200 }).catch(() => ({ events: [] }))).events.some((e) => e.type === "turn_completed") ? true : undefined));
    const work = await start("Put the books on their shelves");
    await ended(work);

    const resize = async (w: number, h: number) => {
      at = { w, h };
      if (WINDOWS) ps("screen-scale.ps1", "-Largest", "MOSS Code"); else say(`the window's place: ${await placeWindow({ x: 0, y: 33, w, h }, { largest: true })}`);
      await sleep(1_500);
      say(`the window: ${J(await page("({ w: innerWidth, h: innerHeight, s: devicePixelRatio, sw: screen.width, sh: screen.height, buttons: navigator.windowControlsOverlay?.getTitlebarAreaRect?.().toJSON?.() })"))}`);
    };
    const open = async () => { here = main; await toCodingSession(cdp, work, press); await sleep(1_500); };
    const panel = "button.cl-panel-toggle[aria-label=Panel]";
    const closePanel = async () => { if (await doc(`${panel}[aria-pressed=true]`) !== undefined) await press("the panel", `${panel}[aria-pressed=true]`); };
    const front = async (name: string) => { await press(name, "[data-panel-tab] [role=tab]", name); await away(); };
    /** Changes, Files and a web page, each in a tab. */
    const threeTabs = async () => {
      // (A session's own window opens with the panel it had.)
      if (await doc("[data-panel-tab-row]") === undefined) await press("the panel", panel);
      await sleep(1_000);
      for (let i = 0; i < 12 && await doc("[data-panel-tab]"); i++) {
        if (await doc("[data-panel-tab][data-active]") === undefined) await press("a tab", "[data-panel-tab] [role=tab]");
        await press("a tab's cross", "[data-panel-tab][data-active] .cl-tab__close");
        await sleep(400);
      }
      if (await doc("[data-panel-tab-row]") === undefined) await press("the panel again", panel);
      for (const [i, kind] of ["diff", "files", "browser"].entries()) {
        if (i > 0 && await doc(`[data-panel-option="${kind}"]`) === undefined) await press("a new tab", ".cl-panel-tabs__new[aria-label='New tab']");
        await press(kind, `[data-panel-option="${kind}"]`);
        await sleep(1_200);
      }
      await press("the address", ".cl-browser__address");
      const box = (await doc(".cl-browser__address"))!.session;
      await cdp.send("Input.insertText", { text: `http://127.0.0.1:${site.port}/` }, box);
      for (const type of ["keyDown", "keyUp"]) await cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, box);
      await until("the page's tab", 30_000, () => doc("[data-panel-tab] [role=tab]", "Opening hours"));
      await sleep(1_500);
    };
    const settings = async () => {
      if (await doc("[data-code-settings]") === undefined) { await press("the person's row", ".cl-sidebar__account"); await press("Settings", "[data-menu-item=settings]"); }
      await press("Appearance", "button.cl-settings__section", "Appearance");
      await until("the text size's row", 10_000, () => doc('[aria-label="Text size"]'));
    };
    const closeSettings = async () => { await page("(document.querySelector('.cl-settings__close')?.click(), true)"); await sleep(500); };
    /** The session's own window: the row pressed with Shift, as a person does. */
    const ownWindow = async () => {
      const tree = await until("the session's row", 15_000, async () => { for (const d of await docs()) { const c = await cdp.centerOf(d.session, sessionRowSelector(work)).catch(() => undefined); if (c !== undefined) return { d, c }; } return undefined; });
      for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x: tree.c.x, y: tree.c.y, button: "left", clickCount: 1, modifiers: 8, buttons: type === "mousePressed" ? 1 : 0 }, tree.d.session);
      here = await until("the session's own window", 30_000, async () => {
        for (const d of await cdp.documents()) if (topOf(d.session) !== main && await cdp.evaluate(d.session, "!!document.querySelector('.cl-window .cl-composer__box')").catch(() => false) === true) return topOf(d.session);
        return undefined;
      });
      await sleep(3_000);
    };
    const closeOwn = async () => { if (here !== undefined && here !== main) await cdp.evaluate(here, "window.close()").catch(() => undefined); here = main; await sleep(1_500); };

    await resize(WINDOWS ? 1920 : 1440, WINDOWS ? 1080 : 900);
    await open();
    // On Windows the usual size first, and the other two where the scale and the size meet; on a Mac those two alone.
    for (const to of WINDOWS ? ["default", "large", "small"] as const : ["large", "small"] as const) {
      const looks = WINDOWS && to !== "default" ? ["light"] as const : ["dark", "light"] as const;
      await setSize(to);
      for (const [w, h] of WINDOWS ? [[1920, 1080]] as const : [[1440, 900], [1024, 768]] as const) {
        await resize(w, h);
        await step("three tabs", threeTabs);
        await shoot("page", away, looks);
        await shoot("tabs", () => front("Changes"), looks);
        await step("the panel closed", closePanel);
        await shoot("menu", async () => { await key("Escape", 27); await press("the model menu", ".cl-composer__under button[aria-label^='Model:']"); }, looks);
        await key("Escape", 27);
        await shoot("settings", settings, looks);
        await closeSettings();
      }
      await step("the session's own window", async () => {
        await ownWindow();
        await shoot("window", away, looks);
        await threeTabs();
        await shoot("window-page", away, looks);
        await shoot("window-tabs", () => front("Changes"), looks);
      });
      await closeOwn();
      await open();
    }
    // The size changes while a web page is looked at, as from Settings: it fills its place again at once, and its button takes a press where it is drawn.
    await step("a page while the size changes", async () => {
      await threeTabs();
      for (const [n, to] of (["large", "small", "default"] as const).entries()) {
        await setSize(to);
        await sleep(1_000);
        await shoot("live", away, ["light"]);
        const all = await cdp.documents();
        const tab = all.find((d) => d.url === `http://127.0.0.1:${site.port}/`), drawn = all.find((d) => d.url.endsWith("viewport.html"));
        if (tab === undefined || drawn === undefined) throw new Error(`no page to press (${all.map((d) => d.url.slice(0, 60)).join(" ")})`);
        const at = (await cdp.centerOf(tab.session, "button"))!;
        say(`the page at ${to}: ${J(await cdp.evaluate(tab.session, "({ w: innerWidth, h: innerHeight })"))}, its view ${J(await cdp.evaluate(drawn.session, "({ w: innerWidth, h: innerHeight, s: devicePixelRatio })"))}`);
        await cdp.click(drawn.session, at.x, at.y);
        await until(`the press at ${to}`, 10_000, async () => (await cdp.evaluate(tab.session, "document.title") === `Booked ${n + 1}` ? true : undefined));
        say(`the page's button took a press at ${to}`);
      }
    });
    await step("the panel closed", closePanel);
    await setSize("large");
    // The size changes with the panel closed that showed a web page: nothing of it comes back over the window.
    await setSize("default");
    await sleep(1_000);
    await shoot("after", away, ["light"]);
    await step("a card", async () => {
      const id = await start("");
      await rpc.request("session.send", { id, message: { text: "please throw the old reading lists away", clientMessageId: crypto.randomUUID() } }, 30_000);
      await toCodingSession(cdp, id, press);
      await until("the card", 60_000, async () => ((await cdp.documents()).some((d) => d.url.startsWith("moss-sealed://card/")) ? true : undefined));
      await sleep(2_500);
      await shoot("card", away);
    });
  } finally { site.stop(true); void model; }
  if (problems.length > 0) throw new Error(problems.join(" ;; ").slice(0, 3_000));
}
