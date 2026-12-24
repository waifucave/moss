// The bench's page: MOSS Code's bar over a conversation, with marks in it drawn in one way (?way=…&marks=4&blur=1&fps=30).
import { botLiveSVG, botSVG, makeBot } from "../../packages/plugin-sdk/src/ui/shards/shard-bots";
import { onOneClock, paceOf } from "../../packages/plugin-sdk/src/ui/shards/one-clock";
const q = new URLSearchParams(location.search);
const way = q.get("way") ?? "was", marks = Number(q.get("marks") ?? 4), glass = q.get("blur") ?? "1", blur = glass === "1", fps = Number(q.get("fps") ?? 30), seed = q.get("seed") ?? "session-5", size = Number(q.get("size") ?? 16);
const bot = makeBot(seed) as any;
document.body.innerHTML = `${glass === "2" ? `<div style="position:absolute;inset:0 0 auto;height:44px;z-index:1;pointer-events:none;background:rgb(255 255 255/86%);backdrop-filter:blur(20px) saturate(1)"></div>` : ""}<div id="bar" style="${blur ? "backdrop-filter:blur(20px) saturate(1)" : glass === "2" ? "background:none" : ""}">${Array.from({ length: Math.max(4, marks) }, (_, i) => `<span class="tab"><span class="m" data-i="${i}"></span>Session ${i}</span>`).join("")}</div><main>${Array.from({ length: 80 }, (_, i) => `<p>Line ${i} of a conversation that lies under the bar and is long enough to fill it.</p>`).join("")}</main>`;
document.querySelector("main")!.scrollTop = 400;
const VB = Number(bot.viewBox.split(" ")[2]), k = size / VB, SVG = "http://www.w3.org/2000/svg";
/** The middle of each piece's box, in the mark's own units (what `transform-box: fill-box` turns about). */
const middles = (() => { const s = document.createElementNS(SVG, "svg"); s.setAttribute("viewBox", bot.viewBox); document.body.append(s); const m = bot.pieces.map((p: any) => { const e = document.createElementNS(SVG, "path"); e.setAttribute("d", p.d); s.append(e); const b = e.getBBox(); return [b.x + b.width / 2, b.y + b.height / 2]; }); s.remove(); return m as number[][]; })();
const S = bot.breathSeconds * 1000, ease = (t: number) => t; // (the real curve is the browser's own below)
/** A piece at `share` (0 at rest, 1 out), as a transform in px of the drawn mark. */
const at = (j: number, share: number) => { const [x, y] = bot.pieces[j].out, s = j % 2 === 0 ? 1 : -1; return `translate(${x * bot.reach * k * share}px,${y * bot.reach * k * share}px) rotate(${s * bot.turnDegrees * share}deg)`; };
/** ease-in-out (cubic-bezier .42,0,.58,1), out and back. */
const bez = (x: number) => { let t = x; for (let i = 0; i < 12; i++) { const f = 3 * (1 - t) * (1 - t) * t * 0.42 + 3 * (1 - t) * t * t * 0.58 + t ** 3 - x; t -= f / (3 * (1 - t) ** 2 * 0.42 + 6 * (1 - t) * t * 0.16 + 3 * t * t * 0.42 || 1); } return 3 * (1 - t) * t * t + t ** 3; };
const shareAt = (j: number, ms: number) => { const p = ((((ms + j * bot.staggerSeconds * 1000) / S) % 1) + 1) % 1; return p < 0.5 ? bez(p * 2) : bez(2 - p * 2); };
const svg = (inner: string, more = "") => `<svg width="${size}" height="${size}" viewBox="${bot.viewBox}" style="position:absolute;inset:0;overflow:visible;${more}">${inner}</svg>`;
const layered = (m: HTMLElement, still = false) => {
  m.style.cssText = `position:relative;display:inline-block;width:${size}px;height:${size}px`;
  m.innerHTML = svg(`<path fill="${bot.seam}" d="${bot.back}"/>`) + bot.pieces.map((p: any, j: number) => svg(`<path fill="currentColor" d="${p.d}"/>`, `transform-origin:${middles[j]![0]! * k}px ${middles[j]![1]! * k}px;${still ? "" : "will-change:transform"}`)).join("");
  return [...m.querySelectorAll<SVGElement>("svg")].slice(1);
};
const all = [...document.querySelectorAll<HTMLElement>(".m")];
all.forEach((m, i) => {
  if (i >= marks || way === "still") { m.innerHTML = botSVG(bot, { size, piece: "currentColor" }); return; }
  if (way === "was") { m.innerHTML = botLiveSVG(bot, { id: `s${i}`, size, mood: "idle", piece: "currentColor" }); return; }
  // (The product's own: its pace, or the one asked for.)
  if (way === "one-clock") { m.innerHTML = botLiveSVG(bot, { id: `s${i}`, size, mood: "idle", piece: "currentColor" }); const pace = q.has("fps") && fps > 0 ? fps : paceOf(bot, "idle", size, devicePixelRatio); if (pace !== undefined) onOneClock(m, pace); return; }
  if (way === "film") {
    // Two of the same, held: the first where it stands at the screen's pace, the second where the clock last put it.
    m.innerHTML = botLiveSVG(bot, { id: `s${i}`, size, mood: "idle", piece: "currentColor" });
    const an = m.getAnimations({ subtree: true }); an.forEach((a) => a.pause());
    ((window as any).film ??= { seconds: bot.whole === "sway" ? 6.4 : bot.breathSeconds, pace: paceOf(bot, "idle", size, devicePixelRatio) ?? 60, whole: bot.whole, put: [] }).put.push((t: number) => { const f = (window as any).film; const at = i === 0 ? t : Math.floor(t * f.pace) / f.pace; an.forEach((a) => { a.currentTime = at * 1000; }); });
    return;
  }
  if (way === "layers") { layered(m).forEach((e, j) => e.animate([{ transform: at(j, 0) }, { transform: at(j, 1) }, { transform: at(j, 0) }], { duration: S, iterations: Infinity, easing: "linear", delay: -j * bot.staggerSeconds * 1000 }).effect!.updateTiming({}) ); m.querySelectorAll("svg").forEach((e) => e.getAnimations().forEach((a) => (a.effect as KeyframeEffect).setKeyframes([{ transform: at([...m.querySelectorAll("svg")].indexOf(e) - 1, 0), easing: "ease-in-out" }, { transform: at([...m.querySelectorAll("svg")].indexOf(e) - 1, 1), easing: "ease-in-out" }, { transform: at([...m.querySelectorAll("svg")].indexOf(e) - 1, 0) }]))); return; }
  if (way === "clock") { layered(m); return; }
  if (way === "strip") {
    const N = Math.round((S / 1000) * fps), pad = 4, w = size + pad * 2;
    // Ready-made pictures side by side, as one drawing the graphics part shifts.
    const frames = Array.from({ length: N }, (_, f) => `<g transform="translate(${f * (w / k) + pad / k} ${pad / k})"><path fill="${bot.seam}" d="${bot.back}"/>${bot.pieces.map((p: any, j: number) => { const [cx, cy] = middles[j]!, v = shareAt(j, (f / N) * S), [x, y] = p.out, s = j % 2 === 0 ? 1 : -1; return `<path fill="currentColor" d="${p.d}" transform="translate(${x * bot.reach * v} ${y * bot.reach * v}) rotate(${s * bot.turnDegrees * v} ${cx} ${cy})"/>`; }).join("")}</g>`).join("");
    m.style.cssText = `display:inline-block;overflow:hidden;width:${w}px;height:${w}px;margin:-${pad}px`;
    m.innerHTML = `<svg width="${N * w}" height="${w}" viewBox="0 0 ${(N * w) / k} ${w / k}" style="display:block;will-change:transform">${frames}</svg>`;
    m.firstElementChild!.animate([{ transform: "translateX(0)" }, { transform: `translateX(-${N * w}px)` }], { duration: S, iterations: Infinity, easing: `steps(${N})` });
  }
});
if (way === "clock") {
  const pieces = all.slice(0, marks).map((m) => [...m.querySelectorAll<SVGElement>("svg")].slice(1));
  setInterval(() => { const now = performance.now(); for (const ps of pieces) ps.forEach((e, j) => { e.style.transform = at(j, shareAt(j, now)); }); }, 1000 / fps);
}
void ease;
document.title = "ready";
