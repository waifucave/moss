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
  // The pictures really put on the screen, counted by the graphics part itself, and what else it did in those seconds.
  let named = false;
  const pictures = async (what: string) => {
    const seen = new Map<string, number>(), T = 6;
    let ended = false;
    const hear = (m: { method: string; params: any }) => {
      if (m.method === "Tracing.dataCollected") for (const e of m.params.value as { name: string; ph: string }[]) if (e.ph !== "E" && e.ph !== "M") seen.set(e.name, (seen.get(e.name) ?? 0) + 1);
      if (m.method === "Tracing.tracingComplete") ended = true;
    };
    cdp.listeners.push(hear);
    try {
      await cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["viz", "cc", "gpu", "blink.animations", "devtools.timeline"] } });
      await sleep(T * 1000);
      await cdp.send("Tracing.end");
      for (let i = 0; i < 60 && !ended; i++) await sleep(500);
    } catch (e) { out(`${what}: no trace: ${e instanceof Error ? e.message : String(e)}`); }
    cdp.listeners.splice(cdp.listeners.indexOf(hear), 1);
    const n = (k: string) => ((seen.get(k) ?? 0) / T).toFixed(1);
    out(`${what}: ${n("Display::DrawAndSwap")} pictures/s drawn; ended ${ended}, ${seen.size} names`);
    if (!named) { named = true; out(`${what}: ${[...seen].sort((x, y) => y[1] - x[1]).slice(0, 40).map(([k, v]) => `${k} ${(v / T).toFixed(1)}/s`).join(", ")}`); }
  };
  const screen = async (what: string) => {
    if (process.env.ON_SCREEN === undefined) return;
    const { spawnSync } = await import("node:child_process");
    for (const l of (spawnSync(process.env.ON_SCREEN, [], { encoding: "utf8" }).stdout ?? "").trim().split("\n")) out(`${what}: on the screen: ${l}`);
    const shot = join(ctx.root, "screen.jpg");
    spawnSync("screencapture", ["-x", "-t", "jpg", shot]);
    spawnSync("sips", ["-Z", "1000", "-s", "formatOptions", "60", shot]);
    const { existsSync, readFileSync } = await import("node:fs");
    if (existsSync(shot)) { const b = readFileSync(shot).toString("base64"); console.log(`@@BEGIN probe screen-${what.replace(/[^a-z0-9]+/gi, "-")}.jpg ${b.length} -`); for (const l of b.match(/.{1,3000}/g) ?? []) console.log(`@@D ${l}`); console.log("@@END probe"); }
  };
  /** The pace the window is offered: asked for by each document itself, so after what is counted, never during it. */
  const offered = async (what: string) => {
    for (const d of await treeDocs(cdp)) { const said = `${String(await cdp.evaluate(d.session, "(async () => { let n = 0; const from = performance.now(); while (performance.now() - from < 2000) { await new Promise((r) => requestAnimationFrame(r)); n++; } return JSON.stringify({ perSecond: n / 2, front: document.hasFocus(), sees: document.visibilityState, held: document.documentElement.hasAttribute('data-moss-paused'), size: [innerWidth, innerHeight] }); })()").catch((e: Error) => e.message))}`; const at = /"perSecond":([\d.]+),"front":true/.exec(said); out(`${what}: offered ${said}${at !== null && Number(at[1]) < 40 ? " -> VOID: the window isn't drawn at the screen's pace here, so what it costs says nothing" : ""}`); }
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
  const variant = process.env.PROBE_VARIANT ?? "?";
  await sleep(60_000);
  // What a mark does now: held by the clock or run by the browser, and how often its place changes.
  const look = async (what: string) => {
    for (const d of await treeDocs(cdp)) {
      const r = String(await cdp.evaluate(d.session, `(async () => { const all = [...document.querySelectorAll('.cl-window__bar .moss-shard')].flatMap((m) => m.getAnimations({ subtree: true })); if (all.length === 0) return ''; let n = 0, last = all[0].currentTime; const from = performance.now(); while (performance.now() - from < 3000) { await new Promise((r) => setTimeout(r, 4)); if (all[0].currentTime !== last) { n++; last = all[0].currentTime; } } return JSON.stringify({ movements: all.length, byThemselves: all.filter((a) => a.playState === 'running').length, putsPerSecond: all[0].playState === 'running' ? 'each picture' : (n / 3).toFixed(1), ratio: devicePixelRatio, size: [innerWidth, innerHeight] }); })()`).catch(() => ""));
      if (r !== "") out(`${variant}, ${what}: marks ${r}`);
    }
  };
  await screen(`${variant} before`);
  // Each twice, turn about, so a runner's own work shows as a difference between two alike.
  for (const round of [1, 2]) {
    await look("as it is");
    await sample(`${variant}, as it is (${round})`, 60);
    await pictures(`${variant}, as it is (${round})`);
    await offered(`${variant} (${round})`);
    await everywhere("(() => { document.documentElement.toggleAttribute('data-moss-resting', true); document.dispatchEvent(new Event('moss:visibilitychange')); })()");
    await sleep(3_000);
    if (variant === "after") { await look("resting"); await sample(`${variant}, resting (${round})`, 60); await pictures(`${variant}, resting (${round})`); }
    await everywhere("(() => { document.documentElement.toggleAttribute('data-moss-resting', false); document.dispatchEvent(new Event('moss:visibilitychange')); })()");
    await everywhere(css("idle-still", "*, *::before, *::after { animation-play-state: paused !important; }"));
    if (variant === "before") { await sleep(3_000); await sample(`${variant}, its movements held (${round})`, 60); await pictures(`${variant}, its movements held (${round})`); }
    await everywhere(css("idle-still", ""));
    await sleep(3_000);
  }
}
