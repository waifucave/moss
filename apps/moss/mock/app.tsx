// The Mac window's page in the mockup: MOSS's own window (src/window/App.tsx) with a bridge that speaks to the mockup's server. The page
// round it (stage.tsx) says its look.
import { createRoot } from "react-dom/client";
import type { MossBridge, ShowWhat } from "../src/shared/view";
import type { Setup } from "./stage";
import { decode, encode, type ToPage } from "./wire";

const page = document.documentElement;
let setup: Setup = { theme: new URLSearchParams(location.search).get("look") === "dark" ? "dark" : "light" };
let version = 0;
/** The file the last message from the glass window's small view was about. */
let lastAbout: string | undefined;

// ---- The look: this device's own, whatever the computer's is ----
const looks = new Set<EventTarget>();
const realMedia = window.matchMedia.bind(window);
window.matchMedia = (query: string): MediaQueryList => {
  const look = /prefers-color-scheme:\s*(dark|light)/.exec(query)?.[1];
  if (look === undefined) return realMedia(query);
  const list = new EventTarget();
  Object.defineProperties(list, { matches: { get: () => setup.theme === look }, media: { value: query } });
  looks.add(list);
  return list as MediaQueryList;
};
let sheet: HTMLLinkElement | undefined;
function styles(): Promise<void> {
  const next = document.createElement("link");
  next.rel = "stylesheet";
  next.href = `/window.css?theme=${setup.theme}&v=${version}`;
  return new Promise((done) => {
    next.onload = next.onerror = () => {
      sheet?.remove();
      sheet = next;
      page.style.colorScheme = setup.theme;
      for (const list of looks) list.dispatchEvent(new Event("change"));
      done();
    };
    document.head.appendChild(next);
  });
}

// ---- The bridge ----
const shows = new Set<(what: ShowWhat) => void>();
const heard = new Map<string, Set<(...args: unknown[]) => void>>();
const asked = new Map<number, { ok: (value: unknown) => void; no: (err: Error) => void }>();
function connect(): Promise<void> {
  const socket = new WebSocket(`ws://${location.host}/bridge`);
  let n = 0;
  const call = (method: string, args: unknown[]): Promise<unknown> => new Promise((ok, no) => {
    asked.set(++n, { ok, no });
    socket.send(encode({ id: n, method, args }));
  });
  return new Promise((ready) => {
    socket.onmessage = (e) => {
      const m = decode(String(e.data)) as ToPage;
      if ("hello" in m) {
        const bridge: Record<string, unknown> = {};
        for (const name of m.hello) {
          bridge[name] = name.startsWith("on")
            ? (fn: (...args: unknown[]) => void) => { const all = heard.get(name) ?? new Set(); heard.set(name, all); all.add(fn); return () => all.delete(fn); }
            : name === "send" ? (...args: unknown[]) => {
                const looked = page.dataset.about, about = looked === lastAbout ? undefined : looked; lastAbout = looked;
                const all = [args[0], args[1], args[2] ?? [], args[3] ?? [], args[4] ?? (about === undefined ? undefined : JSON.parse(about)), args[5] ?? page.dataset.answers];
                while (all.at(-1) === undefined) all.pop();
                return call(name, all);
              }
            : (...args: unknown[]) => call(name, args);
        }
        bridge.onShow = (fn: (what: ShowWhat) => void) => { shows.add(fn); return () => shows.delete(fn); };
        // The bot's screen can be taken over; the picture stands still while the person has it.
        const held = new Set<(tab: string, on: boolean) => void>();
        const takeOver: MossBridge["takeOver"] = { tab: async (id) => ({ tab: id, title: "Coast Railway", held: false }), onHeld: (fn) => { held.add(fn); return () => held.delete(fn); },
          input: () => undefined, take: async (id) => { for (const fn of held) fn(id, true); return true; }, giveBack: async () => true };
        window.moss = Object.assign(bridge as object, { takeOver }) as unknown as MossBridge;
        ready();
      } else if ("styles" in m) { version = m.styles; void styles(); }
      else if ("event" in m) for (const fn of heard.get(m.event) ?? []) fn(...m.args);
      else if ("error" in m) { asked.get(m.id)?.no(new Error(m.error)); asked.delete(m.id); }
      else { asked.get(m.id)?.ok(m.value); asked.delete(m.id); }
    };
    // The server ended or began again: the page starts over once it answers.
    socket.onclose = () => { const again = setInterval(() => { void fetch("/window.css").then(() => { clearInterval(again); location.reload(); }).catch(() => {}); }, 1_000); };
  });
}

/** What the page round this one says; it is said again on every change. */
async function take(next: Setup): Promise<void> {
  const look = next.theme !== setup.theme;
  setup = next;
  if (look) await styles();
}

// A file dragged out of the browser is fetched from the server by the folder or app it is let go of over. The glass window's preload
// (data-moss-glass) hands it over itself, as the app's own would.
window.addEventListener("dragstart", (e) => {
  const said = e.dataTransfer?.getData("application/x-moss-file") ?? "";
  if (said === "" || "mossGlass" in page.dataset) return;
  const name = (JSON.parse(said) as { name: string }).name;
  void fetch("/copy", { method: "POST", body: said });
  e.dataTransfer!.setData("DownloadURL", `application/octet-stream:${name}:${location.origin}/copy/${encodeURIComponent(name)}`);
});

async function start(): Promise<void> {
  window.addEventListener("message", (e: MessageEvent<Setup>) => { if (e.origin === location.origin && e.source === window.parent && e.data.theme !== undefined) void take(e.data); });
  await Promise.all([styles(), connect()]);
  const { App } = await import("../src/window/App");
  createRoot(document.getElementById("mock")!).render(<App />);
  // Wren's conversation shows what is attached to a message that is being written: opening it presses the plus once.
  let pressed = false;
  setInterval(() => {
    const add = document.querySelector<HTMLButtonElement>(".conversation:not([hidden]) textarea[aria-label='Message Wren']")?.closest(".composer__box")?.querySelector<HTMLButtonElement>("[aria-label='Attach files']");
    if (add == null) pressed = false; else if (!pressed) { pressed = true; add.click(); }
  }, 300);
  window.parent.postMessage({ ready: true }, location.origin);
}
void start();
