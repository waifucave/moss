// A connector's page (MCP Apps, spec §5.5) a bot attached to its own message (`MessagePerson`'s `page`, `Message.page`): the page the
// connector's own server drew, closed off from everything else — a sandboxed frame with no same-origin, so it can't read this window's
// storage, cookies or anything outside itself, and no network but what its server declared (the engine builds that policy, `mcp-apps/`,
// and hands it here as `csp`). It talks to its own server only through `bridge().pageRequest`, which asks the engine under the same
// approval a tool call gets; it can open a link or send a message only right after the person's own press inside it, checked in main
// against this frame's place on screen (`pressedIn`), never on the page's own word.
//
// One height, grown to its content and never a scrollbar of its own while it still loads; once shown it never shrinks away from under
// the person, only grows or stays (no jump). A page nothing can open any more (its connector gone, or this app or engine older) shows
// its bot's own words alone, which this message already has beside it.
import { useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";

const MIN_HEIGHT = 72;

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

/** The server's own document, with the policy the engine built from its declared domains, and no way for its markup to add one of its own
 *  (a second CSP only ever narrows further). */
function frameDocument(html: string, csp: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll('"', "&quot;")}">`;
  const head = /<head[^>]*>/i.exec(html);
  return head === null ? `<!doctype html><html><head>${meta}</head><body>${html}</body></html>` : `${html.slice(0, head.index + head[0].length)}${meta}${html.slice(head.index + head[0].length)}`;
}

/** What a page is told of the place it is in (the extension's `hostContext`): the theme, one way to be shown, and the most height it gets. */
const hostContext = (dark: boolean, maxHeight: number) => ({ theme: dark ? "dark" : "light", displayMode: "inline", availableDisplayModes: ["inline"], containerDimensions: { maxHeight } });

export function McpPage({ bot, callId, from }: { bot: string; callId: string; from: string }) {
  const dark = useDark();
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<{ csp: string; html: string; maxHeight: number } | "gone">();
  const [height, setHeight] = useState(MIN_HEIGHT);
  const live = useRef(true);
  const ready = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    let here = true;
    ready.current = false;
    void bridge().pageOpen?.(bot, callId).then((r) => { if (here) setDoc(r ?? "gone"); }, () => { if (here) setDoc("gone"); });
    return () => { here = false; };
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
      const rect = el.getBoundingClientRect();
      const reply = await bridge().pageRequest?.(bot, callId, d, { x: rect.left, y: rect.top, width: rect.width, height: rect.height }).catch(() => undefined);
      if (!live.current || reply === undefined) return;
      for (const m of reply.messages) {
        const result = m["result"];
        if (method === "ui/initialize" && m["id"] === id && typeof result === "object" && result !== null) send({ ...m, result: { ...result, hostContext: { ...((result as { hostContext?: object }).hostContext ?? {}), ...hostContext(dark, doc.maxHeight) } } });
        else send(m);
      }
      if (reply.size !== undefined) setHeight((now) => Math.max(now, Math.min(reply.size!.height, doc.maxHeight)));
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

  if (doc === "gone") return <div className="mcp-page mcp-page--gone">{from}’s page can’t be shown here any more.</div>;
  return (
    <div className="mcp-page" style={{ height: Math.max(MIN_HEIGHT, height) }}>
      {doc === undefined
        ? <div className="mcp-page__wait" aria-hidden="true" />
        : <iframe ref={frame} className="mcp-page__frame" sandbox="allow-scripts" title={from} srcDoc={frameDocument(doc.html, doc.csp)} />}
    </div>
  );
}
