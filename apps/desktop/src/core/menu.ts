import { iconElement } from "@waifucave/moss-plugin-sdk/ui/icon-element";
import { sessionButton, watchSessionList, workRow } from "./menu-row";
import { botLiveSVG, botSVG } from "../../../../packages/plugin-sdk/src/ui/shards/shard-bots";
import type { AtWorkRow } from "../../../../packages/app-release/src/menu-work";
import { codeShard, shardMood, type CodeMenuBridge, type CodeRow } from "../code-menu";

const api = (window as unknown as { codeMenu: CodeMenuBridge }).codeMenu;
const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const panel = get("#panel");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let shard = codeShard();
const notice = get("#notice");
let greeting = true;
let rows: CodeRow[] = [];
panel.style.setProperty("--tint", shard.seam);
new ResizeObserver(() => api.resize(panel.offsetHeight, reduced.matches)).observe(panel);

function face() {
  const mood = shardMood(rows);
  const image = get<HTMLImageElement>("#shard");
  const live = greeting ? "done" : mood === "asking" ? "thinking" : mood;
  const draw = { size: 36, piece: getComputedStyle(panel).color };
  const svg = reduced.matches ? botSVG(shard, draw) : botLiveSVG(shard, { ...draw, mood: live });
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  if (image.getAttribute("src") !== src) image.setAttribute("src", src);
  image.alt = mood === "asking" ? "Waiting for you" : mood;
}
face();
setTimeout(() => { greeting = false; face(); }, 480);
reduced.addEventListener("change", face);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", face);
let opening = false;
async function open(id?: string) {
  if (opening) return;
  opening = true;
  try {
    if (!await api.open(id)) notice.textContent = "Couldn’t open MOSS Code. Try again.";
  } catch { notice.textContent = "Couldn’t open MOSS Code. Try again."; }
  finally { opening = false; }
}
get("#new").append(iconElement("plus", 17));
get("#new").onclick = () => void open();

function drawWork(at: AtWorkRow[]) {
  const box = get("#work");
  box.hidden = at.length === 0;
  box.replaceChildren(...at.map(w => workRow(w, id => api.stop(id).catch(() => false).then(() => read()))));
}

const list = get("#running");
watchSessionList(list);
let previous = "", reading = false;
async function read() {
  if (reading || opening) return;
  reading = true;
  try {
    const view = await api.read();
    const key = JSON.stringify(view);
    if (previous !== key) {
      previous = key;
      const focused = rows.find((_, i) => list.children[i] === document.activeElement)?.id;
      rows = view.sessions;
      shard = codeShard(view.design);
      panel.style.setProperty("--tint", shard.seam);
      face();
      drawWork(view.atWork ?? []);
      list.replaceChildren(...rows.map(row => sessionButton(row, open)));
      if (focused) (list.children[rows.findIndex(s => s.id === focused)] as HTMLElement | undefined)?.focus({ preventScroll: true });
      notice.textContent = rows.length ? "" : "No sessions yet";
    }
  } catch { previous = ""; notice.textContent = "Waiting for MOSS Code"; }
  finally { reading = false; }
}
void read();
setInterval(() => { if (!document.hidden) void read(); }, 3000);
