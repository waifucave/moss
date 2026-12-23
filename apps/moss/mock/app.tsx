// One device's screen in the mockup: MOSS's own window (src/window/App.tsx) with a bridge that speaks to the mockup's server. The page
// round it (stage.tsx) says which device it is, its look, how large the window stands and whether a keyboard is there.
import { createRoot } from "react-dom/client";
import type { MossBridge, ShowWhat } from "../src/shared/view";
import { startTouch } from "./touch";
import { Keys, startKeys } from "./keys";
import type { Setup } from "./stage";
import { decode, encode, type ToPage } from "./wire";

const page = document.documentElement;
const device = new URLSearchParams(location.search).get("device") === "ipad" ? "ipad" : "mac";
let setup: Setup = { theme: "light", keyboard: true, shortcuts: false, mode: "full" };
let version = 0;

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
  next.href = `/window.css?device=${device}&theme=${setup.theme}&v=${version}`;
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
            : (...args: unknown[]) => call(name, args);
        }
        bridge.onShow = (fn: (what: ShowWhat) => void) => { shows.add(fn); return () => shows.delete(fn); };
        window.moss = bridge as unknown as MossBridge;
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
  page.dataset.device = device;
  page.dataset.mode = setup.mode;
  page.dataset.keyboard = setup.keyboard ? "on" : "off";
  if (look) await styles();
  window.dispatchEvent(new CustomEvent("mock:setup", { detail: setup }));
}

async function start(): Promise<void> {
  // App.tsx marks the page with this computer's system; on the iPad no rule for a Mac's own window may count.
  const os = (): void => { const want = device === "ipad" ? "ipad" : "mac"; if (page.dataset.os !== want) page.dataset.os = want; };
  new MutationObserver(os).observe(page, { attributeFilter: ["data-os"] });
  os();
  window.addEventListener("message", (e: MessageEvent<Setup>) => { if (e.origin === location.origin && e.source === window.parent) void take(e.data); });
  await Promise.all([styles(), connect()]);
  if (device === "ipad") {
    startTouch();
    startKeys({ settings: () => { for (const show of shows) show({ page: "settings" }); } });
  }
  const { App } = await import("../src/window/App");
  createRoot(document.getElementById("mock")!).render(<><App />{device === "ipad" ? <Keys /> : null}</>);
  window.parent.postMessage({ ready: device }, location.origin);
}
void start();
