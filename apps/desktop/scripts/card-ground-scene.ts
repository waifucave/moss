// A permission card that waits while the look changes, in a real window: from light to dark and back, by a press in Settings, by the choice Settings
// keeps, and by the Mac's own appearance. Run by full-window-probe.ts (scene "card-ground"), which makes the sample home. The card's texts and answers are
// frames of their own: after each change the ground in each of them is read off the screen beside the card's own, and at the end the card is laid over
// one that came in that look. Pictures are printed into the log as text-size-scene.ts prints its own.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { placeWindow } from "./real-window";

type Doc = { session: string; url: string };
type Look = "dark" | "light";
interface Tools {
  cdp: Cdp; rpc: MossClient; out: string;
  press(what: string, selector: string, text?: string, ms?: number): Promise<void>;
  doc(selector: string, text?: string): Promise<Doc | undefined>;
  docs(): Promise<Doc[]>;
  key(name: string, code: number, modifiers?: number): Promise<void>;
  point(selector: string | undefined, text?: string): Promise<void>;
  page<T>(js: string): Promise<T>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined> | T | undefined): Promise<T>;
  say(line: string): void;
  /** A session whose agent asks for a file in the person's home folder: its card waits. */
  card(): Promise<void>;
}

const AT = { x: 0, y: 33, w: 1440, h: 900 };
const SCALE = 2;
/** How often each way is gone by each route: the fault came in one change of several. */
const TIMES = { choice: 12, system: 6 } as const;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const other = (look: Look): Look => (look === "dark" ? "light" : "dark");

interface Pixels { w: number; h: number; at(x: number, y: number): [number, number, number] }
/** A picture's pixels, through the system's own converter. */
function pixels(png: string): Pixels {
  const file = `${png}.bmp`;
  const p = spawnSync("sips", ["-s", "format", "bmp", png, "--out", file], { encoding: "utf8" });
  if (p.status !== 0) throw new Error(`the picture couldn't be read: ${p.stderr.slice(0, 200)}`);
  const b = readFileSync(file);
  rmSync(file, { force: true });
  const from = b.readUInt32LE(10), w = b.readInt32LE(18), tall = b.readInt32LE(22), h = Math.abs(tall), bytes = b.readUInt16LE(28) / 8, row = Math.ceil((w * bytes) / 4) * 4;
  return { w, h, at: (x, y) => { const i = from + (tall > 0 ? h - 1 - y : y) * row + x * bytes; return [b[i + 2]!, b[i + 1]!, b[i]!]; } };
}
const far = (a: readonly number[], b: readonly number[]): number => Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

interface Box { element: string; x: number; y: number; w: number; h: number }

export async function cardGroundScene(t: Tools): Promise<void> {
  const problems: string[] = [];
  const isDark = () => t.page<boolean>("matchMedia('(prefers-color-scheme: dark)').matches");
  const is = (look: Look) => t.until(`the window ${look}`, 15_000, async () => ((await isDark()) === (look === "dark") ? true : undefined));
  const choose = async (look: Look | "system"): Promise<void> => { await t.rpc.request("ui.set", { patch: { appearance: look } }); };
  const system = (look: Look): void => {
    const p = spawnSync("osascript", ["-e", `tell application "System Events" to tell appearance preferences to set dark mode to ${look === "dark"}`], { encoding: "utf8", timeout: 30_000 });
    if (p.status !== 0) throw new Error(`the Mac's appearance couldn't be set: ${(p.stdout + p.stderr).slice(0, 200)}`);
  };
  const sealed = async (): Promise<Doc[]> => (await t.docs()).filter((d) => d.url.startsWith("moss-sealed://card/"));
  /** Where the card's sealed frames stand in the window, in its points: each frame above one, at its place. */
  const boxes = async (): Promise<Box[]> => {
    const out: Box[] = [];
    for (const d of await sealed()) {
      const parent = t.cdp.frames.get(d.session)?.parent;
      if (parent === undefined || parent === "browser") continue;
      const place = (up: string, url: string) => t.cdp.evaluate(up, `(() => { const f = [...document.querySelectorAll('iframe')].find((e) => e.src === ${JSON.stringify(url)}); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x + f.clientLeft, y: r.y + f.clientTop, w: r.width, h: r.height, own: location.href, element: f.dataset.mossSealed || '' }; })()`).catch(() => null) as Promise<(Box & { own: string }) | null>;
      const own = await place(parent, d.url);
      if (own === null || own.w < 1 || own.h < 1) continue;
      const box: Box = { element: own.element, x: own.x, y: own.y, w: own.w, h: own.h };
      let child = own.own, up = t.cdp.frames.get(parent)?.parent;
      while (up !== undefined && up !== "browser") {
        const f = await place(up, child);
        if (f === null) break;
        box.x += f.x; box.y += f.y; child = f.own; up = t.cdp.frames.get(up)?.parent;
      }
      out.push(box);
    }
    return out;
  };
  const photograph = (name: string): string => {
    const png = join(t.out, `${name}.png`);
    const p = spawnSync("screencapture", ["-x", "-t", "png", `-R${AT.x},${AT.y},${AT.w},${AT.h}`, png], { encoding: "utf8" });
    if (p.status !== 0) throw new Error(`the screen couldn't be photographed: ${p.stderr.slice(0, 200)}`);
    return png;
  };
  const show = (name: string): void => {
    const jpg = join(t.out, `${name}.jpg`);
    spawnSync("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "85", join(t.out, `${name}.png`), "--out", jpg], { stdio: "ignore" });
    const bytes = readFileSync(jpg);
    console.log([`@@BEGIN card-ground ${name}.jpg ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}`, ...(bytes.toString("base64").match(/.{1,3000}/g) ?? []).map((l) => `@@D ${l}`), `@@END card-ground ${name}.jpg`].join("\n"));
  };
  /** The texts whose ground isn't the card's: the empty end of each, beside the card just past it. */
  const wrong = (png: string, at: readonly Box[]): string[] => {
    const p = pixels(png), px = (x: number, y: number) => p.at(Math.round(x * SCALE), Math.round(y * SCALE));
    return at.filter((b) => b.element.startsWith("field:")).flatMap((b) => {
      const inside = px(b.x + b.w - 20, b.y + 5), beside = px(b.x + b.w + 5, b.y + 5);
      return far(inside, beside) > 2 ? [`${b.element} ${inside.join(",")} on ${beside.join(",")}`] : [];
    });
  };
  /** How many of a card's pixels differ between two pictures of it. */
  const apart = (a: string, b: string, at: readonly Box[]): number => {
    const one = pixels(a), two = pixels(b);
    const x0 = Math.min(...at.map((f) => f.x)) - 14, y0 = Math.min(...at.map((f) => f.y)) - 12, x1 = Math.max(...at.map((f) => f.x + f.w)) + 14, y1 = Math.max(...at.map((f) => f.y + f.h)) + 14;
    let n = 0;
    for (let y = Math.round(y0 * SCALE); y < Math.round(y1 * SCALE); y++) for (let x = Math.round(x0 * SCALE); x < Math.round(x1 * SCALE); x++) if (far(one.at(x, y), two.at(x, y)) > 8) n++;
    return n;
  };
  const waits = async (): Promise<Box[]> => {
    await t.card();
    const at = await t.until("the card's frames, each with its size", 60_000, async () => { const b = await boxes(); return b.length >= 5 && b.some((x) => x.element.startsWith("button:")) ? b : undefined; });
    await t.point(undefined);
    await sleep(2_500);
    return await boxes().then((b) => (b.length >= at.length ? b : at));
  };

  await placeWindow(AT);
  await choose("dark");
  await is("dark");
  let at = await waits();
  t.say(`card-ground: the card's frames: ${at.map((b) => `${b.element} ${b.w.toFixed(0)}x${b.h.toFixed(0)} at ${b.x.toFixed(0)},${b.y.toFixed(0)}`).join(" ; ")}`);
  const came: Partial<Record<Look, { png: string; at: Box[] }>> = { dark: { png: photograph("came-in-dark"), at } };
  show("came-in-dark");
  const seen = wrong(came.dark!.png, at);
  if (seen.length > 0) problems.push(`a card that came in dark: ${seen.join(" ; ")}`);

  /** The last picture after a change into each look by each route, for the comparison with a card that came in it. */
  const after: { name: string; look: Look; png: string }[] = [];
  const change = async (route: string, to: Look, n: number, turn: () => Promise<unknown>): Promise<boolean> => {
    const name = `${route}-${other(to)}-to-${to}`;
    await turn();
    await is(to);
    await sleep(1_500);
    const kept = n === 1 ? name : `${name}-${n}`;
    const png = photograph(kept), bad = wrong(png, at);
    if (n === 1) { show(kept); after.push({ name: kept, look: to, png }); }
    if (bad.length === 0) return true;
    t.say(`card-ground: ${name}, change ${n}: ${bad.join(" ; ")}`);
    if (n !== 1) show(kept);
    // Nothing is touched: does it stay? Then the window is made a little lower and put back, which draws it again.
    for (const s of [3, 10]) { await sleep(s * 1_000); t.say(`card-ground: ${name}, change ${n}: ${s === 3 ? 4.5 : 14.5} s after it ${wrong(photograph("later"), at).length === 0 ? "it is right by itself" : "it is still wrong"}`); }
    await placeWindow({ ...AT, h: AT.h - 40 });
    await placeWindow(AT);
    await sleep(1_500);
    t.say(`card-ground: ${name}, change ${n}: after the window was drawn again ${wrong(photograph("later"), at).length === 0 ? "it is right" : "it is still wrong"}`);
    return false;
  };
  const count = async (route: string, times: number, turn: (to: Look) => Promise<unknown>): Promise<void> => {
    const bad = { dark: 0, light: 0 };
    try { for (let n = 1; n <= times; n++) for (const to of ["light", "dark"] as const) if (!await change(route, to, n, () => turn(to))) bad[to]++; }
    catch (e) { const why = `${route}: ${e instanceof Error ? e.message.slice(0, 300) : String(e)}`; t.say(`card-ground: NOT PICTURED ${why}`); problems.push(why); return; }
    t.say(`card-ground: ${route}: light to dark wrong ${bad.dark} of ${times} times, dark to light ${bad.light} of ${times}`);
    if (bad.dark + bad.light > 0) problems.push(`${route}: light to dark wrong ${bad.dark} of ${times} times, dark to light ${bad.light} of ${times}`);
  };

  await count("choice", TIMES.choice, choose);
  // As a person does it: Settings over the window, a press on the row, and Settings closed again.
  await count("settings", 2, async (to) => {
    if (await t.doc("[data-code-settings]") === undefined) { await t.key(",", 188, 4); await sleep(500); }
    if (await t.doc("[data-code-settings]") === undefined) { await t.press("the person's row", ".cl-sidebar__account"); await t.press("Settings", "[data-menu-item=settings]"); }
    await t.until("Settings", 15_000, () => t.doc("[data-code-settings]"));
    await t.press("Appearance", "button.cl-settings__section", "Appearance");
    await t.press(`Theme's ${to}`, `[role=radiogroup][aria-label="Light or dark"] [data-value="${to}"]`);
    await is(to);
    await t.page("(document.querySelector('.cl-settings__close')?.click(), true)");
    await t.until("Settings closed", 15_000, async () => ((await t.doc("[data-code-settings]")) === undefined ? true : undefined));
    await t.point(undefined);
  });
  try {
    system("dark");
    await choose("system");
    await is("dark");
    await sleep(1_500);
    await count("system", TIMES.system, async (to) => system(to));
  } finally { system("light"); }

  // A card that comes in light, and the ones that changed into each look over the ones that came in it.
  await choose("light");
  await is("light");
  at = await waits();
  came.light = { png: photograph("came-in-light"), at };
  show("came-in-light");
  for (const a of after) {
    const n = apart(a.png, came[a.look]!.png, came[a.look]!.at);
    t.say(`card-ground: ${a.name}: ${n} pixels differ from a card that came in ${a.look}`);
    if (n > 40) problems.push(`${a.name}: ${n} pixels differ from a card that came in ${a.look}`);
  }
  await choose("system");
  if (problems.length > 0) throw new Error(problems.join(" ;; ").slice(0, 3_000));
}
