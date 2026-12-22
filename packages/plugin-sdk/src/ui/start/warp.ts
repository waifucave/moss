/** The leaving's times, sizes and curves, as the phones have them (StartWarp.swift, StartStage.kt). Lengths in CSS pixels. */
export const WARP_MS = 1160;
const soft = (t: number) => t * t * (3 - 2 * t);

export function poseAt(ms: number, reach: number) {
  const gold = soft(Math.min(1, Math.max(0, ms / 300)));
  const ring = Math.min(1, Math.max(0, (ms - 400) / 760));
  const out = 1 - (1 - ring) ** 2.4;
  const radius = out * reach * 1.3;
  return {
    gold, ring, radius,
    scale: ring ? .94 + .34 * out : 1 - .06 * gold,
    logo: 1 - soft(Math.min(1, ring / .42)),
    /** The most the ring moves what it passes. */
    bend: ring ? 12 * Math.min(1, radius / 150) * (1 - ring) ** .8 : 0,
    light: ring ? (1 - ring) * .55 / 3 : 0,
  };
}

const RING = .68;
let map: string | undefined;
/** Which way and how strongly each point of the ring moves what is under it: red across, green down, mid-grey for not at all.
 *  None where a canvas can't be drawn: the ring then opens without bending. */
function bendMap(): string | undefined {
  if (map !== undefined) return map;
  const side = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const paint = canvas.getContext("2d");
  const data = paint?.createImageData?.(side, side);
  if (!paint || !data) return undefined;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const u = (x + .5) / side * 2 - 1, v = (y + .5) / side * 2 - 1, far = Math.hypot(u, v) || 1;
    const push = far < 1 ? Math.exp(-(((far - RING) / .15) ** 2)) : 0;
    data.data.set([128 + 127 * push * u / far, 128 + 127 * push * v / far, 128, 255], (y * side + x) * 4);
  }
  paint.putImageData(data, 0, 0);
  return map = canvas.toDataURL();
}

/** Draws the leaving at a time. The app stands untouched under the page: a pane over it bends what shows through. */
export function warp(host: HTMLElement, light: number): (ms: number) => void {
  const page = host.querySelector<HTMLElement>(".start-page")!;
  const mark = host.querySelector<HTMLElement>(".start-mark")!;
  const grey = host.querySelector<SVGElement>(".start-grey")!;
  const gold = host.querySelector<SVGElement>(".start-gold")!;
  const width = host.clientWidth, height = host.clientHeight, x = width / 2, y = height / 2;
  const reach = Math.hypot(x, y);
  const bend = document.createElement("div");
  bend.className = "start-bend";
  const id = page.querySelector("mask")!.id + "-bend";
  const picture = bendMap();
  if (picture !== undefined) bend.innerHTML = `<svg class="start-filter"><filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}" color-interpolation-filters="sRGB">
    <feFlood flood-color="rgb(128,128,128)" result="flat"/><feImage href="${picture}" preserveAspectRatio="none" result="ring"/><feMerge result="map"><feMergeNode in="flat"/><feMergeNode in="ring"/></feMerge>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="0" xChannelSelector="R" yChannelSelector="G"/></filter></svg>`;
  const ring = bend.querySelector("feImage");
  const move = bend.querySelector("feDisplacementMap");
  const glow = document.createElement("div");
  glow.className = "start-light";
  host.prepend(bend);
  page.after(glow);
  mark.style.animation = "none";
  return (ms) => {
    const p = poseAt(ms, reach);
    grey.style.opacity = String(light * (1 - p.gold));
    gold.style.opacity = String(p.gold * p.logo);
    mark.style.transform = `scale(${p.scale})`;
    if (!p.ring) return;
    const at = `circle at ${x}px ${y}px`;
    const middle = Math.min(1, p.radius / 70);
    page.style.maskImage = `radial-gradient(${at},rgb(0 0 0/${1 - middle}) ${Math.max(0, p.radius - 70)}px,#000 ${p.radius}px)`;
    glow.style.background = `radial-gradient(${at},#f6a21700 ${Math.max(0, p.radius - 95)}px,rgb(246 162 23/${p.light}) ${Math.max(1, p.radius - 34)}px,#f6a21700 ${p.radius + 16}px)`;
    if (!ring || !move) return;
    const side = Math.max(60, p.radius / RING);
    for (const [name, value] of [["x", x - side], ["y", y - side], ["width", 2 * side], ["height", 2 * side]] as const) ring.setAttribute(name, String(value));
    move.setAttribute("scale", String(-2 * p.bend));
    bend.style.backdropFilter = `url(#${id})`;
  };
}
