import { botLiveSVG, botSVG } from "../../../../packages/plugin-sdk/src/ui/shards/shard-bots";
import { codeShard, shardMood, type CodeMenuBridge, type CodeRow } from "../code-menu";

const api = (window as unknown as { codeMenu: CodeMenuBridge }).codeMenu;
const get = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const panel = get("#panel");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const shard = codeShard();
const prompt = get<HTMLTextAreaElement>("textarea");
const agent = get<HTMLSelectElement>("#agent");
const send = get<HTMLButtonElement>(".send");
const folder = get("#folder");
const notice = get("#notice");
let busy = false, picked = false, greeting = true;
let rows: CodeRow[] = [];
panel.style.setProperty("--tint", shard.seam);
new ResizeObserver(() => api.resize(panel.offsetHeight, reduced.matches)).observe(panel);

function face() {
  const mood = shardMood(rows);
  const image = get<HTMLImageElement>("#shard");
  const live = greeting ? "done" : mood === "asking" ? "thinking" : mood;
  const draw = { size: 36, piece: "#f7f7f7" };
  const svg = reduced.matches ? botSVG(shard, draw) : botLiveSVG(shard, { ...draw, mood: live });
  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  if (image.getAttribute("src") !== src) image.setAttribute("src", src);
  image.alt = mood === "asking" ? "Waiting for you" : mood;
  image.parentElement!.toggleAttribute("data-asking", mood === "asking");
}
face();
setTimeout(() => { greeting = false; face(); }, 480);
reduced.addEventListener("change", face);
function ready() {
  send.disabled = busy || !agent.value || !picked || !prompt.value.trim();
}
function pickedFolder(name?: string) {
  picked = !!name;
  folder.textContent = name || "Choose folder";
  ready();
}
let previous = "", reading = false;
async function read() {
  if (reading) return;
  reading = true;
  try {
    const view = await api.read();
    const key = JSON.stringify(view);
    if (previous !== key) {
      previous = key;
      rows = view.sessions;
      face();
      const last = agent.value;
      agent.replaceChildren(...view.agents.map(id => new Option(id, id)));
      if (view.agents.includes(last)) agent.value = last;
      pickedFolder(view.folder);
      get("#running").replaceChildren(...rows.map(s => {
        const button = document.createElement("button");
        button.className = "session";
        const title = document.createElement("span");
        title.textContent = s.title;
        const state = document.createElement("small");
        state.textContent = s.backend + " · " + s.state;
        button.append(title, state);
        button.onclick = () => void api.open(s.id);
        return button;
      }));
      notice.textContent = !view.agents.length ? "No coding agent available" : "";
    }
  } catch { previous = ""; notice.textContent = "Waiting for MOSS Code"; }
  finally { reading = false; }
}
get("#open").onclick = () => void api.open();
folder.onclick = async () => { pickedFolder(await api.pick()); prompt.focus(); };
agent.onchange = prompt.oninput = ready;
prompt.onkeydown = event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!send.disabled) prompt.form?.requestSubmit();
  }
};
get<HTMLFormElement>("form").onsubmit = async event => {
  event.preventDefault();
  if (send.disabled) return;
  busy = true;
  ready();
  const text = prompt.value;
  try {
    if (!await api.start(agent.value, text)) notice.textContent = "Choose a folder inside your home and try again.";
    else {
      if (prompt.value === text) prompt.value = "";
      notice.textContent = "Session started";
      void read();
    }
  } catch { notice.textContent = "Couldn't confirm the start. Check MOSS Code."; }
  finally { busy = false; ready(); }
};
void read();
setInterval(() => { if (!document.hidden) void read(); }, 3000);
