// MOSS Code in a real window over a real desktop picture: what the sidebar's glass (the Mac's own material) and the frosted bar look like
// with something behind them, photographed off the runner's screen. Run by `.github/workflows/pictures-code.yml` (mode `glass`) through
// scripts/acceptance/ui-probe.ts with PROBE_REAL_WINDOW=1, which only a GitHub-hosted Mac takes.
//
// It prints, for each desktop picture and appearance: the sidebar's ground down its left margin, the contrast of the sidebar's words on
// the ground they stand on, the bar beside and over a white block scrolled beneath it, and what scrolling costs with the bar as it is and
// with a plain one. It fails when the sidebar isn't tinted by the desktop, when words fall under 4.5:1, or when the bar shows nothing or
// too much. All words and pictures are invented.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Cdp } from "../../../scripts/acceptance/cdp";
import type { MossClient } from "../../../scripts/acceptance/client";
import { readPng, toCodingSession } from "../../../scripts/acceptance/ui-steps";

const OUT = process.env.PICTURES_OUT ?? join(process.cwd(), ".pictures-out");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (line: string) => console.log(`glass: ${line}`);
type Rgb = [number, number, number];

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await probe();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`${what}: not within ${ms / 1000} s`);
    await sleep(400);
  }
}

/** A desktop picture: a ground with two soft lights in it, as PNG. */
async function wallpaper(file: string, ground: Rgb, lights: { x: number; y: number; r: number; colour: Rgb }[]): Promise<void> {
  const w = 960, h = 600, row = w * 3;
  const bmp = Buffer.alloc(54 + row * h);
  bmp.write("BM", 0, "latin1");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(w, 18);
  bmp.writeInt32LE(-h, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const c = [...ground];
    for (const l of lights) {
      const k = Math.max(0, 1 - Math.hypot(x / w - l.x, (y / h - l.y) * (h / w)) / l.r) ** 2;
      for (let i = 0; i < 3; i++) c[i] = c[i]! + (l.colour[i]! - c[i]!) * k;
    }
    for (let i = 0; i < 3; i++) bmp[54 + y * row + x * 3 + i] = Math.round(c[2 - i]!);
  }
  writeFileSync(file, await new Bun.Image(bmp).resize(1920, 1200).png().bytes());
}

const lum = (c: Rgb): number => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: Rgb, b: Rgb): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

export async function run(ctx: { cdp: Cdp; rpc: MossClient; root: string; dummyKey: string }): Promise<void> {
  const { cdp, rpc } = ctx;
  mkdirSync(OUT, { recursive: true });
  const problems: string[] = [];
  // Built by the workflow before the app starts (apps/desktop/scripts/desktop-picture.swift).
  const setter = process.env.DESKTOP_PICTURE ?? "";
  const windows = process.platform === "win32";
  const ps = (...args: string[]) => ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, "desktop-picture.ps1"), ...args];
  /** The runner's whole screen, as a PNG. */
  const photograph = async (file: string): Promise<ReturnType<typeof readPng>> => {
    const p = Bun.spawn(windows ? ps("-Shot", file) : ["screencapture", "-x", "-t", "png", file], { stdout: "ignore", stderr: "pipe" });
    const [err, code] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`the screen couldn't be photographed: ${err.slice(0, 200)}`);
    return readPng(Buffer.from(await Bun.file(file).arrayBuffer()));
  };
  const setDesktop = async (file: string): Promise<void> => {
    const p = Bun.spawn(windows ? ps("-Set", file) : [setter, file], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    say(`desktop ${file.split("/").pop()}: ${(out + err).trim().slice(0, 300)}`);
    if (code !== 0) throw new Error("the desktop picture couldn't be set");
  };
  const papers = { red: join(OUT, "desktop-red.png"), bright: join(OUT, "desktop-bright.png") };
  await wallpaper(papers.red, [60, 8, 16], [{ x: 0.12, y: 0.05, r: 0.45, colour: [235, 60, 70] }, { x: 0.75, y: 0.8, r: 0.5, colour: [150, 20, 40] }]);
  await wallpaper(papers.bright, [250, 246, 235], [{ x: 0.15, y: 0.2, r: 0.4, colour: [255, 214, 90] }, { x: 0.8, y: 0.7, r: 0.5, colour: [150, 215, 255] }]);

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
  await until("the window", 120_000, () => doc(".cl-window, .cl-sidebar, [data-moss-welcome-step]"));
  if (await doc("[data-moss-welcome=skip]") !== undefined) await press("Skip for now", "[data-moss-welcome=skip]");
  const plugin = "moss/model-anthropic";
  const auth = await until("the provider's sign-ins", 90_000, async () => await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: plugin }).catch(() => undefined));
  await rpc.request("plugin.auth.signIn", { id: plugin, index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  mkdirSync(join(ctx.root, "user", "work"), { recursive: true });
  const id = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/work`, model: "anthropic/claude-opus-5-5", prompt: "Say hello" }, 60_000)).session;
  await sleep(6_000);
  await toCodingSession(cdp, id, press);
  const at = await until("the conversation", 30_000, () => doc(".cl-conv__column"));
  const page = <T>(js: string): Promise<T> => cdp.evaluate(at.session, js) as Promise<T>;
  // A long conversation, in the page only: paragraphs, and white blocks the size of a picture.
  await page(`(() => {
    const c = document.querySelector('.cl-conv__column');
    for (let i = 0; i < 60; i++) {
      const u = document.createElement('div'); u.setAttribute('data-filler', i % 6 === 3 ? 'picture' : 'words');
      u.style.cssText = i % 6 === 3 ? 'width:320px;height:220px;margin:18px 0 18px 160px;border-radius:12px;background:#fff;border:1px solid #8888' : 'margin:18px 0;line-height:21px';
      if (i % 6 !== 3) u.textContent = 'The list shows the first ten orders at once and brings the rest while you scroll, so an account with hundreds of orders opens as quickly as a new one. '.repeat(2);
      c.append(u);
    }
    return true; })()`);
  const cpu = async (): Promise<number | undefined> => {
    const info = await cdp.send<{ processInfo: { type: string; cpuTime: number }[] }>("SystemInfo.getProcessInfo").catch(() => undefined);
    return info?.processInfo.filter((p) => p.type.toLowerCase() === "gpu").reduce((n, p) => n + p.cpuTime, 0);
  };
  const scroll = async (name: string): Promise<void> => {
    const from = await cpu();
    const s = await page<{ ms: number; frames: number; p95: number; max: number }>(`(async () => {
      const v = document.querySelector('.cl-conv__viewport'), times = []; let last = await new Promise(requestAnimationFrame); const first = last;
      while (last - first < 6000) { const now = await new Promise(requestAnimationFrame); v.scrollTop = 200 + (now - first) * 0.5; times.push(now - last); last = now; }
      times.sort((a, b) => a - b); return { ms: last - first, frames: times.length, p95: times[Math.floor(times.length * 0.95)], max: times.at(-1) }; })()`);
    const to = await cpu();
    say(`SCROLL ${name}: ${(s.frames * 1000 / s.ms).toFixed(1)} frames a second, p95 ${s.p95.toFixed(1)} ms, longest ${s.max.toFixed(1)} ms, graphics process ${from === undefined || to === undefined ? "unavailable" : `${((to - from) * 100_000 / s.ms).toFixed(1)}% of a core`}`);
  };
  const place = await page<{ x: number; y: number; w: number; h: number }>("({ x: window.screenX, y: window.screenY, w: innerWidth, h: innerHeight })");
  say(`window ${JSON.stringify(place)}`);
  say(`page: ${await page<string>("['prefers-reduced-transparency: reduce','prefers-contrast: more'].map((q) => q + ' ' + matchMedia('(' + q + ')').matches).join(', ') + '; translucent ' + !!document.querySelector('.cl-window[data-translucent]')")}`);
  // With "Reduce transparency" on in the system every surface is solid and there is no glass to photograph.
  if (await page<boolean>("matchMedia('(prefers-reduced-transparency: reduce)').matches")) problems.push("this Mac has Reduce transparency on: the glass can't be shown here");
  // The window's own buttons (Windows, Linux) and the bar's never share a place.
  const last = await page<{ free: number; right: number }>(`(() => { const o = navigator.windowControlsOverlay, r = o?.visible ? o.getTitlebarAreaRect() : undefined; const b = [...document.querySelectorAll('.cl-window__toggles button')].filter((e) => e.getBoundingClientRect().width > 0).pop().getBoundingClientRect(); return { free: r === undefined || r.width === 0 ? innerWidth : r.right, right: b.right }; })()`);
  say(`the bar's last button ends at ${Math.round(last.right)}, the window's own begin at ${Math.round(last.free)}`);
  if (last.right > last.free) problems.push(`the bar's last button (${Math.round(last.right)}) lies under the window's own (from ${Math.round(last.free)})`);
  for (const [paper, file] of Object.entries(papers)) {
    await setDesktop(file);
    for (const scheme of ["dark", "light"] as const) {
      const name = `${paper}-${scheme}`;
      await rpc.request("ui.set", { patch: { appearance: scheme } });
      await until(`the window ${scheme}`, 15_000, async () => ((await page<boolean>(`matchMedia('(prefers-color-scheme: dark)').matches === ${scheme === "dark"}`)) ? true : undefined));
      // A white block half under the bar, words above it.
      // The block is what a picture of the other scheme would be: white in the dark, near black in the light.
      await page(`(() => { document.querySelectorAll('[data-filler=picture]').forEach((e) => { e.style.background = '${scheme === "dark" ? "#fff" : "#111"}'; }); const v = document.querySelector('.cl-conv__viewport'); const b = document.querySelectorAll('[data-filler=picture]')[3]; const bar = document.querySelector('.cl-window__bar').getBoundingClientRect();
        v.scrollTop += b.getBoundingClientRect().top - (bar.bottom - 110); return true; })()`);
      await sleep(2_500);
      const shot = join(OUT, `glass-${name}.png`);
      const img = await photograph(shot);
      const g = await page<{ bar: { bottom: number; h: number; right: number }; block: { x: number; w: number }; side: { x: number; w: number; h: number }; rows: { y: number; h: number; x: number; selected: boolean }[]; screen: number; ink: Record<string, string> }>(`(() => {
        const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom, right: b.right }; };
        const s = getComputedStyle(document.querySelector('.cl-window'));
        return { bar: r(document.querySelector('.cl-window__bar')), block: r(document.querySelectorAll('[data-filler=picture]')[3]), side: r(document.querySelector('.cl-window__sidebar')),
          rows: [...document.querySelectorAll('.cl-sidebar__row')].map((e) => ({ ...r(e), selected: e.getAttribute('aria-current') !== null || !!e.closest('[aria-current]') || !!e.querySelector('[aria-current]') })), screen: screen.width,
          ink: Object.fromEntries(['text', 'text-secondary', 'text-muted'].map((k) => { const e = document.createElement('i'); e.style.color = 'var(--moss-color-' + k + ')'; document.querySelector('.cl-window__sidebar').append(e); const x = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d'); x.fillStyle = getComputedStyle(e).color; x.fillRect(0, 0, 1, 1); e.remove(); return [k, 'rgb(' + [...x.getImageData(0, 0, 1, 1).data].slice(0, 3).join(', ') + ')']; })) }; })()`);
      const wide = (img.rows[0]!.length / img.bpp) / g.screen;
      const px = (x: number, y: number): Rgb => {
        const all: Rgb[] = [];
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const row = img.rows[Math.round((place.y + y) * wide) + dy]!, i = (Math.round((place.x + x) * wide) + dx) * img.bpp;
          all.push([row[i]!, row[i + 1]!, row[i + 2]!]);
        }
        return [0, 1, 2].map((k) => all.map((c) => c[k]!).sort((a, b) => a - b)[12]!) as Rgb;
      };
      // The window must be what is in the photograph: the block's middle has its colour, and the page beside it its own ground.
      const middle = px(g.block.x + g.block.w / 2, g.bar.bottom + 40), pageAt = px(g.block.x + g.block.w + 150, g.bar.bottom + 40);
      const wanted = scheme === "dark" ? [24, 24, 24] : [255, 255, 255];
      if (middle.some((v) => Math.abs(v - (scheme === "dark" ? 255 : 17)) > 5) || pageAt.some((v, i) => Math.abs(v - wanted[i]!) > 6)) {
        problems.push(`${name}: MOSS Code's window isn't in the photograph where it says it is (the block ${middle.join(",")}, the page ${pageAt.join(",")})`);
        continue;
      }
      // Windows puts a window's own border off the screen's edge: the margin is read where it is on it.
      const edge = Math.max(4, 4 - place.x);
      const down = [0.03, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8, 0.9].map((k) => px(g.side.x + edge, g.side.h * k));
      if (down.flat().some((v) => !Number.isFinite(v))) throw new Error(`${name}: the sidebar's margin is off the photograph`);
      say(`${name}: the sidebar down its margin ${down.map((c) => c.join(",")).join(" | ")}`);
      const rgb = (css: string): Rgb => {
        const c = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(css)?.slice(1).map(Number);
        if (c === undefined) throw new Error(`a text colour that can't be read: ${css}`);
        return c as Rgb;
      };
      const marked = g.rows.filter((r) => r.selected).map((r) => px(r.x + edge + 1, r.y + r.h / 2));
      for (const [ink, hex] of Object.entries(g.ink)) {
        const worst = Math.min(...down.map((c) => contrast(rgb(hex), c)));
        const onRow = ink === "text" && marked.length > 0 ? Math.min(...marked.map((c) => contrast(rgb(hex), c))) : undefined;
        say(`${name}: ${ink} ${hex} on the sidebar at least ${worst.toFixed(2)}:1${onRow === undefined ? "" : `, on the marked row ${onRow.toFixed(2)}:1 (${marked[0]!.join(",")})`}`);
        if (worst < 4.5) problems.push(`${name}: ${ink} on the sidebar is ${worst.toFixed(2)}:1`);
        if (onRow !== undefined && onRow < 4.5) problems.push(`${name}: ${ink} on the marked row is ${onRow.toFixed(2)}:1`);
      }
      // A row under the pointer, photographed on its own.
      const plain = g.rows.find((r) => !r.selected);
      if (plain !== undefined) {
        const hover = join(OUT, `glass-${name}-hover.png`);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: plain.x + 40, y: plain.y + plain.h / 2 }, at.session);
        await sleep(600);
        const h = await photograph(hover);
        const row = h.rows[Math.round((place.y + plain.y + plain.h / 2) * wide)]!, i = Math.round((place.x + plain.x + edge + 1) * wide) * h.bpp;
        const under: Rgb = [row[i]!, row[i + 1]!, row[i + 2]!], rest = px(plain.x + edge + 1, plain.y + plain.h / 2);
        const reads = contrast(rgb(g.ink.text!), under);
        say(`${name}: a row under the pointer ${under.join(",")} (at rest ${rest.join(",")}), its words ${reads.toFixed(2)}:1`);
        if (under.every((v, k) => Math.abs(v - rest[k]!) < 3)) problems.push(`${name}: a row under the pointer looks like one at rest`);
        if (reads < 4.5) problems.push(`${name}: words on a row under the pointer are ${reads.toFixed(2)}:1`);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: g.block.x, y: g.bar.bottom + 200 }, at.session);
      }
      const y = g.bar.h - 6;
      const over = px(g.block.x + g.block.w / 2, y), beside = px(g.block.x + g.block.w + 150, y);
      say(`${name}: the bar over the block ${over.join(",")}, beside it ${beside.join(",")}`);
      const trace = Math.abs(over[0] - beside[0]);
      if (trace < 20 || trace > 48) problems.push(`${name}: the bar over the block differs by ${trace} from the bar beside it (the reference: about 32)`);
      if (paper === "red" && scheme === "dark" && Math.max(...down.map((c) => c[0] - c[1])) < 4) problems.push(`${name}: the red desktop doesn't tint the sidebar`);
    }
  }
  await rpc.request("ui.set", { patch: { appearance: "dark" } });
  await sleep(1_000);
  // The system's two settings, as the page is told of them: every glass surface is then a solid colour with nothing blurred behind it.
  for (const [feature, value] of [["prefers-reduced-transparency", "reduce"], ["prefers-contrast", "more"]] as const) {
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: feature, value }] }, at.session);
    await sleep(600);
    const solid = await page<{ bar: string; side: string; blur: string; told: boolean }>(`(() => { const b = getComputedStyle(document.querySelector('.cl-window__bar')), s = getComputedStyle(document.querySelector('.cl-window__sidebar'));
      return { bar: b.backgroundColor, side: s.backgroundColor, blur: b.backdropFilter + ' ' + s.backdropFilter, told: matchMedia('(${feature}: ${value})').matches }; })()`);
    say(`${feature} ${value}: the bar ${solid.bar}, the sidebar ${solid.side}, blur ${solid.blur}`);
    if (!solid.told || /rgba|transparent/.test(solid.bar + solid.side) || solid.blur !== "none none") problems.push(`${feature} ${value}: a surface isn't solid (${JSON.stringify(solid)})`);
  }
  await cdp.send("Emulation.setEmulatedMedia", { features: [] }, at.session);
  for (const round of [1, 2]) {
    await scroll(`round ${round}, the frosted bar`);
    await page("(() => { const s = document.createElement('style'); s.id = 'plain-bar'; s.textContent = '.cl-window__bar { backdrop-filter: none !important; background: var(--moss-color-surface) !important }'; document.head.append(s); return true; })()");
    await scroll(`round ${round}, a plain bar`);
    await page("(() => { document.getElementById('plain-bar').remove(); return true; })()");
  }
  // What the glass costs while nobody touches it: with nothing running, and beside a turn that runs (its dots and its light moving).
  const idle = async (name: string, most: number): Promise<void> => {
    await sleep(3_000);
    const from = await cpu(), at0 = performance.now();
    await sleep(10_000);
    const to = await cpu();
    const share = from === undefined || to === undefined ? undefined : ((to - from) * 100_000) / (performance.now() - at0);
    say(`REST ${name}: graphics process ${share === undefined ? "unavailable" : `${share.toFixed(1)}% of a core`}`);
    if (share === undefined || share > most) problems.push(`${name}: the graphics process takes ${share?.toFixed(1) ?? "an unknown share"}% of a core (at most ${most}%)`);
  };
  await idle("nothing running", 3);
  // A runner's Mac may ask for less motion, and then nothing moves: this number is for a Mac that doesn't.
  say(`the runner asks for less motion: ${await page<boolean>("matchMedia('(prefers-reduced-motion: reduce)').matches")}`);
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] }, at.session);
  await page("(() => { document.querySelectorAll('[data-filler]').forEach((e) => e.remove()); return true; })()");
  await rpc.request("session.send", { id, message: { text: "ACCEPTANCE-SLOW-SILENT Take your time", clientMessageId: crypto.randomUUID() } }, 30_000);
  await until("the turn running", 30_000, async () => ((await page<boolean>("!!document.querySelector('.cl-conv-dots')")) ? true : undefined));
  // The transcript's end, where the dots are, also as the turn's words come: the window stays where a person who reads along has it.
  const toEnd = () => page("(() => { const v = document.querySelector('.cl-conv__viewport'); v.scrollTop = v.scrollHeight; return true; })()");
  await sleep(2_000);
  await toEnd();
  // The number counts only while what moves is on the screen, before and after it is read.
  const moving = () => page<{ inView: number; running: number }>(`(() => { const v = document.querySelector('.cl-conv__viewport').getBoundingClientRect(); const dots = [...document.querySelectorAll('.cl-conv-dots')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.top >= v.top && r.bottom <= v.bottom; }); return { inView: dots.length, running: dots.flatMap((e) => e.getAnimations({ subtree: true })).filter((a) => a.playState === 'running').length }; })()`);
  const before = await moving();
  await idle("a turn running", 25);
  const after = await moving();
  if (after.inView === 0) say(`at the end now: ${JSON.stringify(await page<string>("(document.querySelector('.cl-conv__viewport').innerText || '').slice(-300)"))}, dots in the page ${await page<number>("document.querySelectorAll('.cl-conv-dots').length")}`);
  say(`the running dots in view: ${before.inView} before, ${after.inView} after; animations running ${before.running}, ${after.running}`);
  if ([before, after].some((m) => m.inView === 0 || m.running === 0)) problems.push(`the running turn's cost was read with nothing moving in view (${JSON.stringify({ before, after })})`);
  await rpc.request("ui.set", { patch: { appearance: "system" } }).catch(() => undefined);
  if (problems.length > 0) throw new Error(problems.join("; "));
}
