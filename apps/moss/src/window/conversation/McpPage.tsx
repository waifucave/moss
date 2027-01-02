// A connector's page (MCP Apps, spec §5.5) a bot sent with its message (`Message.page`), as wide as the bubbles may be and as high as it asks, up to the
// engine's most. Its document is on an address of its own (main/page-frames.ts) in a sandboxed frame with no origin: nothing of this window is the
// page's, and it reaches only the hosts its server declared. What it says goes to the engine, which judges it; a link or a message of its counts only
// after the person's own press in that frame, which main saw. Its height is kept while the window is open, so scrolling back doesn't jump.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { bridge } from "../bridge";
import { windowText } from "../window-text";

const MIN_HEIGHT = 72;
/** What a page stands in hears by how much it grew or shrank: its height comes a moment after it is drawn, on a slow computer long after the turn that sent it. */
export const PageGrew = createContext<(place: HTMLElement, by: number) => void>(() => undefined);
/** How high each page was last, by its call. */
const heights = new Map<string, number>();

/** This window's theme, as the page is told it, and told again whenever it changes. */
function useDark(): boolean {
  const [dark, setDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const m = matchMedia("(prefers-color-scheme: dark)"), on = () => setDark(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return dark;
}

/** What a page is told of the place it is in (the extension's `hostContext`): the theme, one way to be shown, and the most height it gets. */
const hostContext = (dark: boolean, maxHeight: number) => ({ theme: dark ? "dark" : "light", displayMode: "inline", availableDisplayModes: ["inline"], containerDimensions: { maxHeight } });

export function McpPage({ bot, callId, from, message }: { bot: string; callId: string; from: string; /** The message it came with. */ message: string }) {
  const dark = useDark();
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<{ src: string; maxHeight: number } | "gone">();
  const [height, setHeight] = useState(() => heights.get(callId) ?? MIN_HEIGHT);
  // As drawn, not as said: a page that can't be shown gives its place to a line, which is lower.
  const page = useRef<HTMLElement>(null), was = useRef<number | undefined>(undefined), grew = useContext(PageGrew);
  useLayoutEffect(() => {
    if (page.current === null) return;
    const high = page.current.offsetHeight, by = high - (was.current ?? high);
    was.current = high;
    if (by !== 0) grew(page.current, by);
  }, [height, doc, grew]);
  const live = useRef(true);
  const ready = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    let here = true, src: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ready.current = false;
    setDoc(undefined);
    const open = async () => {
      const r = await bridge().pageOpen?.(bot, callId).catch(() => undefined);
      if (r === "waiting") {
        if (here) timer = setTimeout(open, 1500);
        return;
      }
      src = r?.src;
      if (here) setDoc(r ?? "gone");
      else if (src) bridge().pageClose?.(src);
    };
    void open();
    return () => { here = false; clearTimeout(timer); if (src !== undefined) bridge().pageClose?.(src); };
  }, [bot, callId]);

  useEffect(() => {
    if (doc === undefined || doc === "gone") return undefined;
    const el = frame.current;
    if (el === null) return undefined;
    const send = (m: unknown) => { try { el.contentWindow?.postMessage(m, "*"); } catch { /* the frame went */ } };
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== el.contentWindow) return;
      const d = e.data;
      if (d === null || typeof d !== "object" || (d as { jsonrpc?: unknown }).jsonrpc !== "2.0") return;
      if (JSON.stringify(d).length > 1_000_000) return;
      const id = (d as { id?: unknown }).id, method = (d as { method?: unknown }).method;
      const reply = await bridge().pageRequest?.(bot, callId, d, doc.src).catch(() => undefined);
      if (!live.current || reply === undefined) return;
      for (const m of reply.messages) {
        const result = m["result"];
        if (method === "ui/initialize" && m["id"] === id && typeof result === "object" && result !== null) send({ ...m, result: { ...result, hostContext: { ...((result as { hostContext?: object }).hostContext ?? {}), ...hostContext(dark, doc.maxHeight) } } });
        else send(m);
      }
      if (reply.size !== undefined) { const high = Math.max(MIN_HEIGHT, Math.min(reply.size.height, doc.maxHeight)); heights.set(callId, high); setHeight(high); }
      if (reply.openLink !== undefined) void bridge().openLink(reply.openLink);
      if (method === "ui/notifications/initialized") ready.current = true;
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [doc, bot, callId, dark]);

  // The theme changed under a page already open: told once it said it is ready, never before (the extension's rule).
  useEffect(() => {
    if (!ready.current || doc === undefined || doc === "gone") return;
    try { frame.current?.contentWindow?.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: hostContext(dark, doc.maxHeight) }, "*"); } catch { /* the frame went */ }
  }, [dark, doc]);

  if (doc === "gone") return <GonePage page={page} bot={bot} from={from} message={message} />;
  return (
    <figure className="mcp-page" ref={page}>
      <div className="mcp-page__place" style={{ height }}>
        {doc !== undefined && <iframe ref={frame} className="mcp-page__frame" sandbox="allow-scripts" aria-label={windowText("moss.bots.connector.page", { from })} src={doc.src} />}
      </div>
      <figcaption className="mcp-page__from">{from}</figcaption>
    </figure>
  );
}

/** Its connector is gone, or nothing is left to draw it from: the message's words stand, and the bot can be asked for it again. */
function GonePage({ page, bot, from, message }: { page: RefObject<HTMLElement | null>; bot: string; from: string; message: string }) {
  const [asked, setAsked] = useState(false);
  const [why, setWhy] = useState<string>();
  const ask = () => {
    setAsked(true);
    setWhy(undefined);
    void bridge().send(bot, "Show me that page again.", [], [], undefined, message).then((r) => { if (!r.ok) { setAsked(false); setWhy(r.why); } }, () => { setAsked(false); setWhy(windowText("moss.bots.engine.messageFailed")); });
  };
  return (
    <div className="mcp-page mcp-page--gone" ref={page as RefObject<HTMLDivElement | null>} data-gone>
      <span>{windowText("moss.bots.connector.gone", { from })}</span>
      {!asked && <button type="button" onClick={ask}>{windowText("moss.bots.connector.ask")}</button>}
      {why !== undefined && <span role="alert">{why}</span>}
    </div>
  );
}
