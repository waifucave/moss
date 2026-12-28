// MOSS Code at its three text sizes, in a real window 1440 and 1024 wide, dark and light: a session with the panel open, a menu, Settings, a permission
// card that waits; then a card answered at Large and at Small by the system's own mouse. Run by full-window-probe.ts (scene "text-size"), which makes the
// sample home. Every picture is printed into the log as pictures-code.yml prints its own, and what is cut off at a size that isn't at Default is said by name.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { TEXT_FACTORS, TEXT_SIZE_KEY, TEXT_SIZE_PLUGIN, type TextSize } from "../src/main/text-size";

type Doc = { session: string; url: string };
interface Tools {
  cdp: Cdp; rpc: MossClient; out: string; home: string;
  press(what: string, selector: string, text?: string, ms?: number): Promise<void>;
  doc(selector: string, text?: string): Promise<Doc | undefined>;
  docs(): Promise<Doc[]>;
  key(name: string, code: number, modifiers?: number): Promise<void>;
  point(selector: string | undefined, text?: string): Promise<void>;
  page<T>(js: string): Promise<T>;
  end(): Promise<unknown>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined): Promise<T>;
  say(line: string): void;
  /** The session with the long conversation. */
  open(): Promise<void>;
  /** A session whose agent asks for a file in the person's home folder: its card waits. */
  card(): Promise<void>;
  /** A session whose agent asks a question: it waits, and no card does. */
  ask(): Promise<void>;
}

const AT = { x: 0, y: 33 };
const WIDTHS = [{ w: 1440, h: 900 }, { w: 1024, h: 768 }] as const;
const SIZES: readonly TextSize[] = ["default", "large", "small"];
const FILE = "books-for-the-train.txt";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What a document cuts off or lets out of the window: words in a place too narrow for them, and controls past the window's side. */
const CUT = `(() => {
  const name = (e) => (e.className && e.className.toString ? e.className.toString().split(' ')[0] : '') || e.tagName;
  const seen = new Set();
  for (const e of document.querySelectorAll('body *')) {
    const b = e.getBoundingClientRect();
    if (b.width < 1 || b.height < 1 || b.bottom < 0 || b.top > innerHeight) continue;
    const s = getComputedStyle(e);
    if (s.visibility === 'hidden') continue;
    const words = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() !== '');
    if (words && e.scrollWidth > e.clientWidth + 1 && s.overflowX !== 'visible' && s.display !== 'inline') seen.add('cut ' + name(e));
    if (words && e.scrollHeight > e.clientHeight + 2 && s.overflowY === 'hidden' && s.display !== 'inline') seen.add('low ' + name(e));
    if (e.matches('button, input, [role=menuitem], [role=tab], a') && (b.right > innerWidth + 1 || b.left < -1)) seen.add('out ' + name(e));
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) seen.add('sideways by ' + (document.documentElement.scrollWidth - innerWidth));
  return [...seen];
})()`;

export async function textSizeScene(t: Tools): Promise<void> {
  const problems: string[] = [];
  const main = async (): Promise<{ w: number; h: number; s: number }> => t.page("({ w: innerWidth, h: innerHeight, s: devicePixelRatio })");
  const resize = async (w: number, h: number, size: TextSize): Promise<void> => {
    const done = spawnSync("osascript", ["-e", `tell application "System Events" to tell (first process whose name is "Electron")
    set frontmost to true
    set position of window 1 to {${AT.x}, ${AT.y}}
    set size of window 1 to {${w}, ${h}}
    return (position of window 1) & (size of window 1)
  end tell`], { encoding: "utf8", timeout: 30_000 });
    const factor = TEXT_FACTORS[size];
    await t.until(`the window ${w} wide at ${size}`, 15_000, async () => { const m = await main(); return Math.abs(m.w - w / factor) <= 2 && Math.abs(m.s - 2 * factor) < 0.01 ? true : undefined; }).catch(async (e: unknown) => {
      t.say(`the window's place: ${(done.stdout + done.stderr).trim()}; its page ${JSON.stringify(await main())}`);
      throw e;
    });
    t.say(`text-size: ${size}, the window ${w} x ${h}, its page ${JSON.stringify(await main())}`);
  };
  const setSize = async (size: TextSize): Promise<void> => {
    const from = Date.now();
    await t.rpc.request("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: size });
    await t.until(`the page at ${size}`, 15_000, async () => (Math.abs((await main()).s - 2 * TEXT_FACTORS[size]) < 0.01 ? true : undefined));
    t.say(`text-size: ${size} was there ${Date.now() - from} ms after it was chosen`);
  };
  const show = (name: string): void => {
    const png = join(t.out, `${name}.png`), jpg = join(t.out, `${name}.jpg`);
    spawnSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "78", png, "--out", jpg], { stdio: "ignore" });
    const bytes = readFileSync(existsSync(jpg) ? jpg : png);
    console.log([`@@BEGIN text-size ${name}.jpg ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`, ...(bytes.toString("base64").match(/.{1,3000}/g) ?? []).map((l) => `@@D ${l}`), `@@END text-size ${name}.jpg`].join("\n"));
  };
  /** What each scene cuts off at Default, by scene and width: only what a size adds is worth a word. */
  const usual = new Map<string, Set<string>>();
  const shoot = async (scene: string, size: TextSize, at: { w: number; h: number }, ready: () => Promise<unknown>): Promise<void> => {
    for (const scheme of ["dark", "light"] as const) {
      const name = `${scene}-${at.w}-${size}-${scheme}`;
      try {
        await t.rpc.request("ui.set", { patch: { appearance: scheme } });
        await t.until(`the window ${scheme}`, 15_000, async () => ((await t.page<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`)) ? true : undefined));
        await sleep(600);
        await ready();
        await sleep(900);
        const p = spawnSync("screencapture", ["-x", "-t", "png", `-R${AT.x},${AT.y},${at.w},${at.h}`, join(t.out, `${name}.png`)], { encoding: "utf8" });
        if (p.status !== 0) throw new Error(`the screen couldn't be photographed: ${p.stderr.slice(0, 200)}`);
        show(name);
        if (scheme === "light") continue;
        const cut = new Set<string>();
        for (const d of await t.docs()) {
          if (!/^moss-(core|plugin|sealed):/.test(d.url) || d.url.includes("surface=")) continue;
          const list = await t.cdp.evaluate(d.session, CUT).catch(() => []) as string[];
          for (const c of list) cut.add(`${d.url.replace(/[?#].*/, "").replace(/(moss-sealed:\/\/card\/).*/, "$1")} ${c}`);
        }
        const key = `${scene}-${at.w}`;
        if (size === "default") usual.set(key, cut);
        else {
          const more = [...cut].filter((c) => !usual.get(key)?.has(c));
          t.say(`text-size: ${name}: ${more.length === 0 ? "nothing cut off that isn't at Default" : `CUT OFF, not at Default: ${more.join(" ; ")}`}`);
          for (const c of more) if (/ (sideways|out) /.test(c)) problems.push(`${name}: ${c}`);
        }
      } catch (e) { problems.push(`${name}: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`); t.say(`text-size: NOT PICTURED ${name}: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`); }
    }
  };
  const clear = async (): Promise<void> => { await t.key("Escape", 27); await t.key("Escape", 27); };
  const panel = "button.cl-panel-toggle[aria-label=Panel]";
  const closePanel = async (): Promise<void> => { if (await t.doc(`${panel}[aria-pressed=true]`) !== undefined) await t.press("the panel", `${panel}[aria-pressed=true]`).catch(() => undefined); };

  const settings = async (size: TextSize): Promise<void> => {
    if (await t.doc("[data-code-settings]") === undefined) { await t.key(",", 188, 4); await sleep(500); }
    if (await t.doc("[data-code-settings]") === undefined) { await t.press("the person's row", ".cl-sidebar__account"); await t.press("Settings", "[data-menu-item=settings]"); }
    await t.press("Appearance", "button.cl-settings__section", "Appearance");
    await t.until("the text size's row", 10_000, () => t.doc(`[aria-label="Text size"] [data-value="${size}"][aria-checked=true]`));
  };
  const closeSettings = async (): Promise<void> => { await t.page("(document.querySelector('.cl-settings__close')?.click(), true)"); await sleep(400); };
  /** Where a bell stands in the window's page: the app's own, over the window's frame, or the one the window draws while a card waits or Settings dims it. */
  const bellAt = async (selector: string): Promise<string | undefined> => {
    const d = await t.doc(selector);
    if (d === undefined) return undefined;
    return String(await t.cdp.evaluate(d.session, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return r.width === 0 ? '' : [r.x, r.y, r.width, r.height].map((n) => n.toFixed(1)).join(' '); })()`)) || undefined;
  };
  const OWN_BELL = "[data-notices-row]", SHELL_BELL = ".cl-bell__button";

  await t.open();
  // Once as a person does it: a press on the row in Settings, and back.
  await resize(1440, 900, "default");
  for (const size of ["large", "default"] as const) {
    if (await t.doc("[data-code-settings]") === undefined) await t.key(",", 188, 4);
    if (await t.doc("[data-code-settings]") === undefined) { await t.press("the person's row", ".cl-sidebar__account"); await t.press("Settings", "[data-menu-item=settings]"); }
    await t.press("Appearance", "button.cl-settings__section", "Appearance");
    const from = Date.now();
    await t.press(`Text size's ${size}`, `[role=radiogroup][aria-label="Text size"] [data-value="${size}"]`);
    await t.until(`the window at ${size}, pressed in Settings`, 15_000, async () => (Math.abs((await main()).s - 2 * TEXT_FACTORS[size]) < 0.01 ? true : undefined));
    t.say(`text-size: a press in Settings drew the window at ${size} (${Date.now() - from} ms, half a second of it the press's own)`);
  }
  await t.page("(document.querySelector('.cl-settings__close')?.click(), true)");
  for (const size of SIZES) {
    await setSize(size);
    for (const at of WIDTHS) {
      await resize(at.w, at.h, size);
      await t.press("Changes", "button.cl-panel-toggle[aria-label=Changes]").catch((e: unknown) => problems.push(`Changes at ${size}, ${at.w}: ${String(e).slice(0, 200)}`));
      await sleep(2_500);
      await shoot("panel", size, at, async () => { await t.end(); await t.point(".cl-composer__box"); });
      await closePanel();
      await shoot("menu", size, at, async () => { await clear(); await t.end(); await t.press("the model menu", ".cl-composer__under button[aria-label^='Model:']"); });
      await clear();
      await shoot("settings", size, at, () => settings(size));
      await closeSettings();
    }
  }
  // The panel's other parts, at Large in the narrow window: the file list and a terminal.
  await setSize("large");
  await resize(1024, 768, "large");
  for (const part of ["Files", "Terminal"] as const) {
    try {
      await closePanel();
      await t.press(part, `button.cl-panel-toggle[aria-label=${part}]`);
      await sleep(3_000);
      await shoot(`panel-${part.toLowerCase()}`, "large", { w: 1024, h: 768 }, async () => t.point(".cl-composer__box"));
    } catch (e) { problems.push(`the panel's ${part}: ${String(e).slice(0, 200)}`); }
  }
  await closePanel();

  // The card that waits, at every size.
  await t.card();
  const sealed = async (): Promise<Doc[]> => (await t.docs()).filter((d) => d.url.startsWith("moss-sealed://card/"));
  await t.until("the card", 60_000, async () => ((await sealed()).length > 0 ? true : undefined));
  await sleep(2_500);
  for (const size of SIZES) {
    await setSize(size);
    for (const at of WIDTHS) {
      await resize(at.w, at.h, size);
      await sleep(1_500);
      await shoot("card", size, at, () => t.point(undefined));
      const read = await Promise.all((await sealed()).filter((d) => d.url.includes("/button")).map(async (d) => String(await t.cdp.evaluate(d.session, "(document.querySelector('.seal-button')?.innerText ?? '?').trim() + ': ' + document.body.dataset.ready").catch(() => "?"))));
      t.say(`text-size: card-${at.w}-${size}: ${read.join(", ")}`);
      if (!read.length || read.some((r) => !r.endsWith(": yes"))) problems.push(`the card at ${size}, ${at.w}: not every button is ready for a press (${read.join(", ")})`);
      if (at.w !== 1024) continue;
      // The bell's list with a card waiting, and Settings over both: the window draws the bell itself, and what dims the window lies over it.
      await shoot("card-bell", size, at, async () => { if (await t.doc(".cl-bell__panel") === undefined) await t.press("the bell", SHELL_BELL); });
      await t.press("the bell again", SHELL_BELL).catch(() => undefined);
      await shoot("card-settings", size, at, () => settings(size));
      await closeSettings();
    }
  }

  // A press of the system's own mouse on the card's button, where the page says it stands: the frames above it, each at its place, times the factor.
  const mouse = join(t.out, "..", "mouse-press");
  const built = spawnSync("swiftc", [join(import.meta.dir, "mouse-press.swift"), "-o", mouse], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`the mouse couldn't be built: ${built.stderr.slice(-300)}`);
  const onScreen = async (size: TextSize): Promise<{ x: number; y: number }> => t.until(`Allow once at ${size}`, 30_000, async () => {
    for (const d of await sealed()) {
      const c = await t.cdp.centerOf(d.session, ".seal-button", "Allow once").catch(() => undefined);
      if (c === undefined) continue;
      let x = c.x, y = c.y, child = d.url;
      for (let up = t.cdp.frames.get(d.session)?.parent; up !== undefined && up !== "browser"; up = t.cdp.frames.get(up)?.parent) {
        const f = await t.cdp.evaluate(up, `(() => { const f = [...document.querySelectorAll('iframe')].find((e) => e.src === ${JSON.stringify(child)}); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x + f.clientLeft, y: r.y + f.clientTop, own: location.href }; })()`).catch(() => null) as { x: number; y: number; own: string } | null;
        if (f === null) return undefined;
        x += f.x; y += f.y; child = f.own;
      }
      return { x: Math.round(AT.x + x * TEXT_FACTORS[size]), y: Math.round(AT.y + y * TEXT_FACTORS[size]) };
    }
    return undefined;
  });
  const file = join(t.home, FILE);
  for (const [i, size] of (["large", "small"] as const).entries()) {
    try {
      if (i > 0) { await t.card(); await t.until("another card", 60_000, async () => ((await sealed()).length > 0 ? true : undefined)); }
      rmSync(file, { force: true });
      await setSize(size);
      await resize(1024, 768, size);
      await sleep(3_000);
      const at = await onScreen(size);
      const p = spawnSync(mouse, [String(at.x), String(at.y)], { encoding: "utf8", timeout: 20_000 });
      t.say(`text-size: the mouse pressed at ${at.x},${at.y} (${(p.stdout + p.stderr).trim() || `status ${p.status}`})`);
      await t.until(`the file the card allowed at ${size}`, 30_000, () => (existsSync(file) ? true : undefined));
      t.say(`text-size: a press of the mouse on Allow once at ${size} counted, and its command ran`);
    } catch (e) { problems.push(`the mouse's press at ${size}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  // The app's own bell, which stands over the window's frame while no card waits: its list, and the window's own in its place once Settings lies over the window.
  await t.ask();
  await t.until("the app's own bell", 60_000, () => bellAt(OWN_BELL));
  for (const size of SIZES) {
    try {
      await setSize(size);
      for (const at of WIDTHS) {
        await resize(at.w, at.h, size);
        await sleep(1_000);
        const own = await t.until("the app's own bell", 15_000, () => bellAt(OWN_BELL));
        await shoot("bell", size, at, async () => { if (await t.doc("[data-notices-list]") === undefined) await t.press("the bell", OWN_BELL); });
        await t.press("the bell again", OWN_BELL).catch(() => undefined);
        await shoot("bell-settings", size, at, () => settings(size));
        const drawn = await t.until("the window's own bell under Settings", 15_000, () => bellAt(SHELL_BELL));
        t.say(`text-size: bell-${at.w}-${size}: the app's at ${own}, the window's under Settings at ${drawn}`);
        if (own !== drawn) problems.push(`the bell moves at ${size}, ${at.w}: ${own}, then ${drawn}`);
        await closeSettings();
      }
    } catch (e) { problems.push(`the bell at ${size}: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`); }
  }
  await setSize("default");
  await t.rpc.request("plugin.settings.set", { id: TEXT_SIZE_PLUGIN, key: TEXT_SIZE_KEY, value: null });
  await resize(1512, 949, "default");
  if (problems.length > 0) throw new Error(problems.join(" ;; ").slice(0, 3_000));
}
