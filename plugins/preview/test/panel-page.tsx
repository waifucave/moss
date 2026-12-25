// The panel on a page of its own, for a picture of it (scripts/acceptance/simulator-real.ts): the real component, styles and decoder, fed with what a real
// simulator's stream and an agent's touch gave. `window.PANEL` holds them; `window.PANEL_READY` is true once the picture and the mark are drawn.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { createRoot } from "react-dom/client";
import "../../moss/plugins/shell/gallery/theme.css";
import "../client/styles.css";
import en from "../locales/en.json";
import { PreviewPanel } from "../client";
import { AGENT_EVENT, type AgentEvent, type Device } from "../shared/protocol";

const page = window as unknown as { PANEL: { device: Device; stream: string[]; agent: AgentEvent }; PANEL_READY?: boolean };
const { device, stream, agent } = page.PANEL;
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") ?? "light";

const listeners = new Map<string, (data: unknown) => void>();
let accept: ((body: ReadableStream<Uint8Array>, meta: object) => void) | undefined;
const strings = en.strings as Record<string, string>;
const api = {
  host: {
    call: async (name: string) => {
      if (name === "status") return { tool: { kind: "ready" }, devices: [device] };
      if (name !== "open") return { ok: true };
      accept?.(new ReadableStream<Uint8Array>({ start(c) { for (const s of stream) c.enqueue(Uint8Array.from(atob(s), (x) => x.charCodeAt(0))); } }), { udid: device.udid });
      return { kind: "streaming", udid: device.udid, liveInput: true };
    },
    on: (event: string, l: (data: unknown) => void) => { listeners.set(event, l); return () => listeners.delete(event); },
  },
  streams: { accept: (_name: string, take: typeof accept) => { accept = take; return () => { accept = undefined; }; } },
  downloads: { fetch: async () => ({ base: "" }) },
};
const runtime = runtimeWith({ api: () => api as never, t: (_id: string, key: string) => strings[key] ?? key });
createRoot(document.getElementById("root")!).render(<TestLayer runtime={runtime}><PreviewPanel props={{ session: "s1" }} /></TestLayer>);

const timer = setInterval(() => {
  const canvas = document.querySelector<HTMLCanvasElement>("canvas[data-preview=screen]");
  if (!canvas?.width) return;
  if (document.querySelector('[data-preview="agent-touch"]') === null) { listeners.get(AGENT_EVENT)?.(agent); return; }
  clearInterval(timer);
  setTimeout(() => { page.PANEL_READY = true; }, 500);
}, 200);
