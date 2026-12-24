// Measures what MOSS Code's window goes on doing with nobody at it: per scene, what moves in each document, and the app's own CPU by process.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseIpcLine } from "../../apps/desktop/src/main/ui/ipc-stats";
import type { Cdp } from "./cdp";
import type { MossClient } from "./client";
import { shellDoc, treeDocs } from "./ui-steps";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const out = (line: string) => process.stdout.write(`[idle] ${line}\n`);

export async function run(ctx: { cdp: Cdp; rpc: MossClient; home: string; root: string; dummyKey: string }): Promise<void> {
  const { cdp, rpc } = ctx;
  const readLog = () => { try { return readFileSync(join(ctx.home, "logs", "app.log"), "utf8"); } catch { return ""; } };
  for (const end = Date.now() + 180_000; (await shellDoc(cdp)) === undefined; await sleep(500)) if (Date.now() > end) throw new Error("the shell never drew");
  const auth = await rpc.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: "moss/model-anthropic" });
  await rpc.request("plugin.auth.signIn", { id: "moss/model-anthropic", index: auth.auth.find((a) => a.method === "api-key")!.index, key: ctx.dummyKey });
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]!.name;
  const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.model !== undefined)?.model;
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) {
    const folder = `work-${i % 3}`;
    mkdirSync(join(ctx.root, "user", folder), { recursive: true });
    try { ids.push((await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}`, ...(model === undefined ? {} : { model }), prompt: `Say something about the number ${i}.` }, 60_000)).session); }
    catch (e) { out(`session ${i}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  out(`${ids.length} sessions, model ${model ?? "none"}`);

  const MOVES = `(() => {
    const at = new Map();
    for (const a of document.getAnimations()) {
      if (a.playState !== "running") continue;
      const e = a.effect && a.effect.target, t = a.effect && a.effect.getComputedTiming();
      const near = e && e.closest ? (e.closest("[data-shard]") ? "shard " + e.closest("[data-shard]").getAttribute("data-mood") + " in " + (e.closest("[data-shard]").parentElement?.className?.baseVal ?? e.closest("[data-shard]").parentElement?.className) : (e.className?.baseVal ?? e.className ?? e.tagName)) : "?";
      const k = near + " | " + (t && t.iterations === Infinity ? "endless" : "ends");
      at.set(k, (at.get(k) ?? 0) + 1);
    }
    return JSON.stringify([...at]);
  })()`;
  const glass = `(() => { const n = new Map(); for (const e of document.querySelectorAll("*")) for (const p of [undefined, "::before", "::after"]) { const f = getComputedStyle(e, p).backdropFilter; if (f && f !== "none" && (p === undefined || getComputedStyle(e, p).content !== "none")) n.set((e.className?.baseVal ?? e.className) + (p ?? "") + " " + f, 1); } return JSON.stringify([...n.keys()]); })()`;
  const metrics = async () => {
    const m = new Map<string, Record<string, number>>();
    for (const d of await cdp.documents()) {
      try {
        await cdp.send("Performance.enable", {}, d.session);
        const r = await cdp.send<{ metrics: { name: string; value: number }[] }>("Performance.getMetrics", {}, d.session);
        m.set(`${d.session}|${d.url.replace(/mount=[0-9a-f]+/, "")}`, Object.fromEntries(r.metrics.map((x) => [x.name, x.value])));
      } catch { /* a document that went */ }
    }
    return m;
  };
  const sample = async (what: string, seconds: number) => {
    const from = readLog().length, a = await metrics();
    await sleep(seconds * 1000);
    const b = await metrics();
    const parsed = readLog().slice(from).split("\n").filter((l) => l.includes("ipc: ")).flatMap((l) => { const p = parseIpcLine(l); return p === undefined ? [] : [p]; });
    const mean = (xs: number[]) => (xs.length === 0 ? NaN : xs.reduce((x, y) => x + y, 0) / xs.length);
    const by = (type: string) => mean(parsed.map((p) => p.cpu.filter((x) => x.type === type).reduce((x, y) => x + y.percent, 0))).toFixed(1);
    out(`${what}: main ${by("Browser")} %, windows ${by("Tab")} %, graphics ${by("GPU")} %, ${mean(parsed.map((p) => p.inPerSecond)).toFixed(1)} messages/s (${parsed.length} lines)`);
    for (const [k, v] of b) {
      const w = a.get(k);
      if (w === undefined) continue;
      const d = (n: string) => (v[n] ?? 0) - (w[n] ?? 0);
      if (d("RecalcStyleCount") > seconds / 2 || d("TaskDuration") > 0.1) out(`    ${k.split("|")[1]}: styles ${(d("RecalcStyleCount") / seconds).toFixed(1)}/s, layouts ${(d("LayoutCount") / seconds).toFixed(1)}/s, script ${((100 * d("ScriptDuration")) / seconds).toFixed(1)} %, tasks ${((100 * d("TaskDuration")) / seconds).toFixed(1)} %`);
    }
  };
  const everywhere = async (js: string) => { for (const d of await cdp.documents()) await cdp.evaluate(d.session, js).catch(() => undefined); };
  const css = (id: string, text: string) => `(() => { let s = document.getElementById(${JSON.stringify(id)}); if (!s) { s = document.createElement("style"); s.id = ${JSON.stringify(id)}; document.documentElement.append(s); } s.textContent = ${JSON.stringify(text)}; })()`;
  const scene = async (what: string) => {
    await sleep(60_000);
    for (const d of await cdp.documents()) {
      const m = String(await cdp.evaluate(d.session, MOVES).catch(() => "[]"));
      if (m !== "[]") out(`${what}: moves in ${d.url.replace(/mount=[0-9a-f]+/, "")}: ${m}`);
      const g = String(await cdp.evaluate(d.session, glass).catch(() => "[]"));
      if (g !== "[]" && !d.url.startsWith("moss-core://")) out(`${what}: glass in ${d.url.replace(/mount=[0-9a-f]+/, "")}: ${g.slice(0, 700)}`);
    }
    for (const d of await treeDocs(cdp)) out(`${what}: ${String(await cdp.evaluate(d.session, `JSON.stringify({ sees: document.visibilityState, held: document.documentElement.hasAttribute("data-moss-paused"), calm: matchMedia("(prefers-reduced-motion: reduce)").matches, solid: matchMedia("(prefers-reduced-transparency: reduce)").matches, front: document.hasFocus(), size: [innerWidth, innerHeight, devicePixelRatio], shards: [...document.querySelectorAll("[data-shard]")].map((e) => (e.parentElement?.className?.baseVal ?? e.parentElement?.className) + ":" + e.dataset.mood + (e.hasAttribute("data-still") ? ":still" : ":moves") + ":" + e.style.width) })`).catch((e) => e))}`);
    await sample(`${what}, as it is`, 40);
    await everywhere(css("idle-still", "*, *::before, *::after { animation-play-state: paused !important; }"));
    await sleep(3_000);
    await sample(`${what}, its CSS animations held`, 30);
    await everywhere(css("idle-still", ""));
    await everywhere(css("idle-glass", "*, *::before, *::after { backdrop-filter: none !important; }"));
    await sleep(3_000);
    await sample(`${what}, without glass`, 30);
    await everywhere(css("idle-glass", ""));
  };
  const press = async (selector: string) => {
    for (let i = 0; i < 60; i++, await sleep(500)) for (const d of await treeDocs(cdp)) {
      const c = await cdp.centerOf(d.session, selector).catch(() => undefined);
      if (c !== undefined) { await cdp.click(d.session, c.x, c.y); return; }
    }
    out(`nothing to press at ${selector}`);
  };
  for (const id of ids.slice(0, 4)) { await press(`[data-session=${JSON.stringify(id)}]`); await sleep(2_000); }
  await scene("a session at rest, four tabs");
  /** The same four marks drawn another way, in place: 4 s a breath, five pieces, 16 px. */
  const other = (way: string) => `(() => {
    const px = 16, n = 5, S = 4000, N = 48;
    const piece = (j) => { const a = (j / n) * 2 * Math.PI, b = ((j + 0.9) / n) * 2 * Math.PI; return [[1, 1], [1 + 6 * Math.cos(a), 1 + 6 * Math.sin(a)], [1 + 6 * Math.cos((a + b) / 2), 1 + 6 * Math.sin((a + b) / 2)], [1 + 6 * Math.cos(b), 1 + 6 * Math.sin(b)]].map(([x, y]) => [x + 7, y + 7]); };
    const off = (j, t) => { const a = ((j + 0.45) / n) * 2 * Math.PI, k = (1 - Math.cos(2 * Math.PI * t)) / 2; return [Math.cos(a) * k, Math.sin(a) * k]; };
    const marks = [...document.querySelectorAll("[data-shard] .moss-shard__svg")];
    clearInterval(window.__idleTimer);
    for (const m of marks) { m.__was ??= m.innerHTML; m.innerHTML = ""; }
    const way = ${JSON.stringify(way)};
    if (way === "was") { for (const m of marks) m.innerHTML = m.__was; return marks.length; }
    if (way === "canvas") {
      const cs = marks.map((m) => { const c = document.createElement("canvas"); const r = devicePixelRatio; c.width = c.height = px * r; c.style.cssText = "width:16px;height:16px;display:block"; m.append(c); const g = c.getContext("2d"); g.scale(r, r); g.fillStyle = getComputedStyle(m).color; return g; });
      const draw = () => { const t = (performance.now() % S) / S; for (const g of cs) { g.clearRect(0, 0, px, px); for (let j = 0; j < n; j++) { const [dx, dy] = off(j, t); g.beginPath(); for (const [x, y] of piece(j)) g.lineTo(x + dx, y + dy); g.fill(); } } };
      window.__idleTimer = setInterval(draw, 1000 / 12); draw();
      return marks.length;
    }
    if (way === "strip") {
      let d = "";
      for (let f = 0; f < N; f++) for (let j = 0; j < n; j++) { const [dx, dy] = off(j, f / N); d += "M" + piece(j).map(([x, y]) => (x + dx + f * px).toFixed(2) + " " + (y + dy).toFixed(2)).join("L") + "Z"; }
      for (const m of marks) {
        m.innerHTML = '<span style="display:block;width:16px;height:16px;overflow:hidden"><svg width="' + N * px + '" height="16" style="display:block;will-change:transform"><path fill="currentColor" d="' + d + '"/></svg></span>';
        m.querySelector("svg").animate([{ transform: "translateX(0)" }, { transform: "translateX(-" + N * px + "px)" }], { duration: S, iterations: Infinity, easing: "steps(" + N + ")" });
      }
      return marks.length;
    }
    // Each piece a layer of its own, moved by the graphics part at every picture of the screen.
    for (const m of marks) {
      m.innerHTML = '<span style="display:block;position:relative;width:16px;height:16px">' + Array.from({ length: n }, (_, j) => '<svg width="16" height="16" style="position:absolute;inset:0;will-change:transform"><path fill="currentColor" d="M' + piece(j).map((p) => p.map((v) => v.toFixed(2)).join(" ")).join("L") + 'Z"/></svg>').join("") + "</span>";
      [...m.querySelectorAll("svg")].forEach((e, j) => { const [x, y] = off(j, 0.5); e.animate([{ transform: "translate(0,0)" }, { transform: "translate(" + x + "px," + y + "px)" }, { transform: "translate(0,0)" }], { duration: S, iterations: Infinity, easing: "ease-in-out" }); });
    }
    return marks.length;
  })()`;
  const rate = async (what: string) => {
    for (const d of await treeDocs(cdp)) {
      const r = String(await cdp.evaluate(d.session, `document.querySelector("[data-shard]") === null ? "" : new Promise((ok) => { let n = 0; const from = performance.now(); const go = () => { n++; if (performance.now() - from > 4000) ok(((1000 * n) / (performance.now() - from)).toFixed(1)); else requestAnimationFrame(go); }; requestAnimationFrame(go); })`).catch((e) => String(e)));
      if (r !== "") out(`${what}: the screen's own pace here is ${r} pictures/s`);
    }
  };
  await rate("before");
  for (const way of ["was", "layers", "strip", "canvas"]) for (const blur of [true, false]) {
    for (const d of await treeDocs(cdp)) await cdp.evaluate(d.session, other(way)).catch((e) => out(`${way}: ${String(e)}`));
    await everywhere(css("idle-glass", blur ? "" : "*, *::before, *::after { backdrop-filter: none !important; }"));
    await sleep(4_000);
    await sample(`marks drawn as ${way}${blur ? "" : ", no blur"}`, 30);
  }
}
