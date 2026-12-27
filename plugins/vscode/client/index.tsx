import { kitText as viewText } from "@waifucave/moss-plugin-sdk/ui";
// The MOSS Editor panel: the editor's own page, served by the editor's server on this computer, in a frame beside a code
// session, on the session's folder. `EditorPanel` fills the `panel` spot keyed `vscode`, in coding sessions
// (`when.session`). The host half starts the server, shares it between panels and
// stops it 15 minutes after the last one closed; this half asks it for the page, says it is still open, and shows a Reload
// bar when the engine started the server again.
import { useTabTitle, useHoldAwake, usePluginApi, useTokens } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { foldedAt, lookOf } from "../shared/look";
import { BEAT_MS, DIRTY_MS, RESTARTED_EVENT, type OpenAnswer } from "../shared/protocol";
import { drawWhileStarting } from "./still-frame";

export interface EditorPanelProps { session?: string }

/** What the panel shows: waiting for the server, or an answer of the host half. */
type View = { kind: "loading" } | OpenAnswer;

/** The server starts on the first open; a computer under load may take a while: a generous wait. */
const OPEN_TIMEOUT_MS = 10 * 60_000;

const newLease = (): string => `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

const centered = { position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 16, textAlign: "center" } as const;

export function EditorPanel({ props }: { props: EditorPanelProps }) {
  const api = usePluginApi();
  const tokens = useTokens();
  /** The panel's own width, folded or wide (`shared/look.ts`): measured on the root below, before the open asks with it, and —
   *  because a panel can mount hidden (width 0) before its tab comes to the front — once more at the first nonzero width, then
   *  never again: the fold it drives is the editor's start-up hiding of its side bar, and chasing every later resize would churn
   *  the editor's settings for no later effect. */
  const box = useRef<HTMLDivElement | null>(null);
  /** The frame with the editor's page. */
  const page = useRef<HTMLIFrameElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    const at = el.clientWidth;
    if (at > 0) { setNarrow(foldedAt(at)); return; }
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) { setNarrow(foldedAt(w)); ro.disconnect(); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const look = useRef(lookOf(tokens, narrow));
  look.current = lookOf(tokens, narrow);
  /** The look the host half last got (with the open, or after a change). */
  const lookGiven = useRef<string | undefined>(undefined);
  const lease = useRef(newLease());
  /** What the panel opened with (the session's computer and folder), and the page it frames now. */
  const opened = useRef<{ computer?: string; root?: string }>({});
  /** `opened` has been read from the session: unsaved work is asked for its folder only after that. */
  const known = useRef(false);
  const framed = useRef<string | undefined>(undefined);
  const [view, setView] = useState<View>({ kind: "loading" });
  /** Bumped by Reload: the page is asked for again and the frame made anew. */
  const [round, setRound] = useState(0);
  /** Bumped when a beat finds the server on a new page: the frame is made anew, with no second open. */
  const [frame, setFrame] = useState(0);
  const [restarted, setRestarted] = useState(false);
  /** The editor holds unsaved work (a buffer it keeps a backup of): the window keeps this frame awake. The editor keeps that
   *  work on disk and puts it back by itself when it opens again, so MOSS asks nothing before a close, a leave or a quit. */
  const [dirty, setDirty] = useState(false);
  const [active, setActive] = useState<string>();
  useTabTitle(active ?? opened.current.root?.split("/").filter(Boolean).at(-1));
  useHoldAwake(dirty, { survivesQuit: true });
  /** The frame the token has been sent for (its key): the page is framed after that. */
  const [primedKey, setPrimedKey] = useState("");
  const frameKey = `${round}-${frame}-${view.kind === "ready" ? view.src : ""}`;
  const primed = primedKey === frameKey;
  const [loadedKey, setLoadedKey] = useState("");

  useEffect(() => {
    let live = true;
    setView({ kind: "loading" });
    void (async () => {
      try {
        const session = props.session !== undefined && api.sessions?.get !== undefined ? await api.sessions.get(props.session) : undefined;
        opened.current = {
          ...(session?.computer !== undefined ? { computer: session.computer } : {}),
          ...(session?.root !== undefined ? { root: session.root } : {}),
        };
        known.current = true;
        // A theme or width change may land while the server is opening. Remember
        // exactly what we sent so the ready effect can forward any newer look.
        const openingLook = look.current.settings;
        const answer = await api.host.call<OpenAnswer>("open", { lease: lease.current, ...opened.current, look: openingLook }, { timeoutMs: OPEN_TIMEOUT_MS });
        if (live) {
          lookGiven.current = JSON.stringify(openingLook);
          framed.current = answer.kind === "ready" ? answer.src : undefined;
          setView(answer);
        }
      } catch (err) {
        if (live) setView({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => { live = false; };
    // The panel is for one session: a different session mounts another panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.session, round]);

  // Still open: the host half stops the server 15 minutes after the last panel is gone. A beat answers the page too: when
  // the server was started again (its host half stopped while this panel was open) it is a different page, and the frame
  // is made anew on it.
  useEffect(() => {
    if (view.kind !== "ready") return;
    const t = setInterval(() => {
      void api.host.call<OpenAnswer>("beat", { lease: lease.current, ...opened.current }, { timeoutMs: OPEN_TIMEOUT_MS }).then((answer) => {
        if (answer.kind !== "ready" || answer.src === framed.current) return;
        framed.current = answer.src;
        setRestarted(false);
        setView(answer);
        setFrame((n) => n + 1);
      }, () => undefined);
    }, BEAT_MS);
    return () => clearInterval(t);
  }, [view.kind, api]);

  // Unsaved work of this panel's folder, asked every DIRTY_MS for as long as the panel is open. The last answer stands through a
  // reload, a new page or a call that fails (the work is still on disk): only an answer that says clean lets the hold go, so it
  // doesn't blink while the page is built again.
  useEffect(() => {
    let live = true;
    const ask = () => void (known.current ? api.host.call<{ dirty?: boolean; active?: string }>("dirty", { ...opened.current }) : Promise.resolve(undefined)).then((a) => {
      if (live && typeof a?.dirty === "boolean") { setDirty(a.dirty); setActive(a.active); }
    }, () => undefined);
    ask();
    const t = setInterval(ask, DIRTY_MS);
    return () => { live = false; clearInterval(t); };
  }, [api]);

  // Apply changes before navigation or after this page loads. During navigation the
  // workbench can already have read the initial settings but not yet be watching them.
  // Keep the latest look in React until the new frame can receive the change.
  const looked = JSON.stringify(look.current.settings);
  const loadingPage = primed && loadedKey !== frameKey;
  useEffect(() => {
    if (view.kind !== "ready" || loadingPage || lookGiven.current === looked) return;
    lookGiven.current = looked;
    void api.host.call("look", { settings: look.current.settings }).catch(() => undefined);
  }, [api, looked, view.kind, loadingPage]);

  // The page came: it starts its parts now (`still-frame.ts`).
  useEffect(() => (page.current === null || loadedKey !== frameKey ? undefined : drawWhileStarting(page.current)), [loadedKey, frameKey]);

  // The token's load always ends (a load event, or an error page): if neither comes, the page is framed after a few seconds anyway.
  useEffect(() => {
    if (view.kind !== "ready" || primed) return;
    const t = setTimeout(() => setPrimedKey(frameKey), 8_000);
    return () => clearTimeout(t);
  }, [view.kind, primed, frameKey]);

  // Closed.
  useEffect(() => {
    const id = lease.current;
    return () => { void api.host.call("release", { lease: id }).catch(() => undefined); };
  }, [api]);

  // The engine started the server again (an exit nobody asked for): the page in the frame lost its connection.
  useEffect(() => api.host.on(RESTARTED_EVENT, () => setRestarted(true)), [api]);

  const reload = () => {
    setRestarted(false);
    setRound((n) => n + 1);
  };

  if (view.kind === "ready") {
    return (
      <div ref={box} style={{ position: "relative", width: "100%", height: "100%", display: "flex", flexDirection: "column" }}>
        {restarted && (
          <div role="status" data-vscode="reload-bar" style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 10px" }}>
            <span style={{ flex: 1 }}>{viewText("moss.kit.vscode.restarted")}</span>
            <button type="button" onClick={reload}>{viewText("moss.kit.part.reload")}</button>
          </div>
        )}
        {/* The server's address with the token sets its token cookie and sends the person on; the app's frames can't follow that redirect, so it
            is loaded first, out of sight, and the page the frame shows is the one it sends them to, which the cookie lets in. */}
        {!primed && <iframe key={`prime-${frameKey}`} data-vscode="prime" aria-hidden="true" tabIndex={-1} src={view.src} onLoad={() => setPrimedKey(frameKey)} style={{ position: "absolute", width: 0, height: 0, border: 0, visibility: "hidden" }} />}
        {primed && <iframe key={frameKey} ref={page} data-vscode="frame" aria-label={viewText("moss.kit.vscode.name")} src={view.page} onLoad={() => setLoadedKey(frameKey)} style={{ flex: 1, width: "100%", border: 0 }} />}
      </div>
    );
  }
  return (
    <div ref={box} style={{ position: "relative", width: "100%", height: "100%" }}>
      <div role="status" data-vscode={view.kind} style={centered}>
        {view.kind === "loading" && viewText("moss.kit.vscode.opening")}
        {view.kind === "elsewhere" && viewText("moss.kit.vscode.elsewhere", { computer: view.computer })}
        {view.kind === "unsupported" && viewText("moss.kit.vscode.unsupported", { system: view.system })}
        {view.kind === "failed" && (
          <div>
            <p>{view.message}</p>
            <button type="button" onClick={reload}>{viewText("moss.kit.editor.retry")}</button>
          </div>
        )}
      </div>
    </div>
  );
}
