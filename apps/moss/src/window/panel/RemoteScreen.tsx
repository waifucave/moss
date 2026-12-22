// Another of the person's computers' screens in the side panel (the owner's ruling: remote control is built in). The person presses
// Watch beside a computer in Settings; this panel lists that computer's displays, and a press on one starts the session. The picture is
// the shared viewer's (H.264 through WebCodecs, or still pictures on a slow relay, which the panel says); the person's pointer, wheel,
// keys and typed text go to the computer as their own input. What is held is let go when the panel loses the focus or is hidden, and the
// session ends on both computers when the panel closes.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { cursorTransform, displayPoint, IN_CONTROL, limitLine, numbersLine, pastedOf, RELAY_NOTICE, sessionLine, wheelPixels, type CursorShape, type Picture, type ViewerNumbers, type ViewerState } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { UltraThinMaterial } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import type { RemoteDisplay, RemoteScreenPort } from "../../shared/remote-screen";
import { remoteScreenPort, startRemoteView, type RemoteView, type RemoteViewHooks } from "./remote-view";

const HIDDEN_KEYS = { position: "absolute", left: 0, top: 0, width: 2, height: 20, opacity: 0, border: 0, padding: 0, resize: "none", outline: "none", pointerEvents: "none" } as const;

const label = (d: RemoteDisplay): string => `${d.main ? "Main display" : "Display"} ${d.width} by ${d.height}`;

export function RemoteScreen(props: { computer: string; onClose: () => void; port?: RemoteScreenPort; hooks?: Partial<RemoteViewHooks> }) {
  const { computer } = props;
  const port = props.port ?? remoteScreenPort(window.moss ?? {});
  const [displays, setDisplays] = useState<RemoteDisplay[] | { why: string } | undefined>(undefined);
  const [away, setAway] = useState<string[]>([]);
  const [controlling, setControlling] = useState(false);
  const [starting, setStarting] = useState(false);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState<{ display: RemoteDisplay; view: RemoteView } | undefined>(undefined);
  const [state, setState] = useState<ViewerState | undefined>(undefined);
  const [cursor, setCursor] = useState<{ x: number; y: number; shape?: CursorShape } | undefined>(undefined);
  const [numbers, setNumbers] = useState<ViewerNumbers | undefined>(undefined);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const viewRef = useRef<RemoteView | undefined>(undefined);
  const closing = useRef(false);

  const list = (): void => {
    setDisplays(undefined);
    setSaid(undefined);
    if (port === undefined) return;
    void port.displays(computer).then((r) => {
      setAway(r.ok ? r.away ?? [] : []);
      setDisplays(r.ok ? (r.displays.length > 0 ? r.displays : { why: r.reason ?? `${computer} has no display to watch.` }) : { why: r.why });
    });
  };
  useEffect(() => { list(); }, [port, computer]);

  // The view goes away with the panel (or the computer it shows): the session ends on both computers.
  useEffect(() => {
    closing.current = false;
    return () => { closing.current = true; void viewRef.current?.close(); viewRef.current = undefined; };
  }, []);
  useEffect(() => {
    setShown(undefined); setState(undefined); setCursor(undefined); setNumbers(undefined);
    const v = viewRef.current;
    viewRef.current = undefined;
    void v?.close();
  }, [computer]);

  // A covered window or a hidden panel lets go of what is held and stops decoding; the focus leaving does too.
  useEffect(() => {
    const onVis = (): void => { const v = viewRef.current?.viewer; if (document.hidden) v?.hide(); else v?.show(); };
    document.addEventListener("visibilitychange", onVis);
    const onBlur = (): void => viewRef.current?.viewer.releaseAll();
    window.addEventListener("blur", onBlur);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("blur", onBlur); };
  }, []);

  const draw = (p: Picture): void => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (c === null || c === undefined || ctx === null || ctx === undefined) return;
    if (c.width !== p.width || c.height !== p.height) { c.width = p.width; c.height = p.height; }
    ctx.drawImage(p.image, 0, 0);
  };

  // Watching is the live view from the first second; taking over only adds the pointer and the keyboard, on the same view.
  const watch = async (d: RemoteDisplay): Promise<void> => {
    if (port === undefined || starting) return;
    setStarting(true);
    setControlling(false);
    setSaid(undefined);
    const hooks: RemoteViewHooks = { draw, onState: setState, onCursor: setCursor, onNumbers: setNumbers, ...props.hooks };
    const r = await startRemoteView(port, computer, d, hooks);
    setStarting(false);
    if (!r.ok) { setSaid(r.why); return; }
    if (closing.current) { void r.view.close(); return; }
    viewRef.current = r.view;
    setState(r.view.viewer.state);
    setShown({ display: d, view: r.view });
  };

  const stop = async (): Promise<void> => {
    const v = viewRef.current;
    viewRef.current = undefined;
    setShown(undefined); setState(undefined); setCursor(undefined); setNumbers(undefined);
    await v?.close();
  };

  const pointOf = (e: { clientX: number; clientY: number }) => {
    const el = box.current;
    if (el === null || shown === undefined) return undefined;
    const r = el.getBoundingClientRect();
    return displayPoint({ left: r.left, top: r.top, width: r.width, height: r.height }, shown.display, e.clientX, e.clientY);
  };

  // The wheel needs `preventDefault`, which React's own passive wheel listener cannot do.
  const onWheel = useRef<(e: WheelEvent) => void>(() => {});
  onWheel.current = (e) => {
    const v = viewRef.current?.viewer;
    if (!controlling || v === undefined) return;
    e.preventDefault();
    const w = wheelPixels(e);
    v.wheel(w.dx, w.dy);
  };
  useEffect(() => {
    const el = box.current;
    if (el === null) return;
    const fn = (e: WheelEvent): void => onWheel.current(e);
    el.addEventListener("wheel", fn, { passive: false });
    return () => el.removeEventListener("wheel", fn);
  }, [shown]);

  const name = computer;
  const viewer = controlling ? shown?.view.viewer : undefined;
  return (
    <aside className="panel" data-col="panel" data-remote-screen={computer} aria-label={`${name}'s screen`}>
      <UltraThinMaterial as="header" surface="bar" className="panel__head">
        <h2>{name}'s screen</h2>
        <button type="button" className="icon-button" aria-label="Close the screen panel" title="Close" onClick={props.onClose}>
          <MossIcon name="close" size={17} />
        </button>
      </UltraThinMaterial>
      <section className="screen ma2-screen" aria-label={`${name}'s screen`}>
        {port === undefined ? <p className="muted" data-remote-note>This MOSS can't watch another environment's screen.</p> : null}
        {port !== undefined && shown === undefined ? (
          <div data-remote-displays>
            {displays === undefined ? <p className="muted">Reading {name}'s displays…</p> : null}
            {displays !== undefined && !Array.isArray(displays) ? <p className="muted" role="status" data-remote-why>{displays.why.startsWith(computer) ? displays.why : `${computer} — ${displays.why}`}</p> : null}
            {Array.isArray(displays) ? (
              <ul className="kv">
                {displays.map((d) => (
                  <li key={d.id} data-display={d.id}>
                    <span>{label(d)}</span>
                    <button type="button" className="text-button" data-watch disabled={starting} onClick={() => void watch(d)}>{starting ? "Opening…" : "Watch"}</button>
                  </li>
                ))}
              </ul>
            ) : null}
            {Array.isArray(displays) && away.length > 0 ? (
              <div className="muted" data-remote-away>
                <span>When no one is there</span>
                <ul style={{ margin: "4px 0 8px", padding: 0, listStyle: "none", display: "grid", gap: 4 }}>{away.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            ) : null}
            {said !== undefined ? <p className="add__note" role="status" data-remote-said>{said}</p> : null}
            {displays !== undefined ? <button type="button" className="text-button" data-remote-refresh onClick={list}>Read the displays again</button> : null}
          </div>
        ) : null}
        {shown !== undefined && state !== undefined ? (
          <>
            {state.session !== undefined && state.phase === "live" ? <p className="muted" role="status" data-screen-session={state.session}>{sessionLine(state.session, controlling)}</p> : null}
            {state.notice !== undefined ? <p className="muted" role="status" data-screen-notice>{computer} — {state.notice}</p> : null}
            {state.relayed ? <p className="muted" role="status" data-relay-notice>{RELAY_NOTICE}</p> : null}
            <div
              ref={box} className="screen__view ma2-remote" role="group" aria-label={`${name}'s screen${controlling ? ", you can click and type on it" : ", viewing only"}`} data-remote-view data-phase={state.phase}
              style={{ aspectRatio: `${shown.display.width} / ${shown.display.height}`, position: "relative", cursor: "default", background: "#000" }}
              onPointerDown={(e) => {
                if (!controlling || state.phase === "ended") return;
                e.preventDefault();
                try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* a pointer that is gone */ }
                keys.current?.focus();
                const p = pointOf(e);
                if (p !== undefined) viewer?.down(e.button, p.x, p.y, e.detail);
              }}
              onPointerUp={(e) => { const p = pointOf(e); if (p !== undefined) viewer?.up(e.button, p.x, p.y, e.detail); }}
              onPointerMove={(e) => { const p = pointOf(e); if (p !== undefined) viewer?.move(p.x, p.y); }}
              onPointerCancel={() => viewer?.releaseButtons()}
              onLostPointerCapture={() => viewer?.releaseButtons()}
              onContextMenu={(e) => e.preventDefault()}
            >
              <canvas ref={canvas} style={{ width: "100%", height: "100%", display: "block", pointerEvents: "none" }} />
              {cursor?.shape !== undefined ? (
                <img
                  alt="" draggable={false} src={`data:image/png;base64,${cursor.shape.png}`} data-remote-cursor
                  style={{ position: "absolute", pointerEvents: "none", left: `${(cursor.x / shown.display.width) * 100}%`, top: `${(cursor.y / shown.display.height) * 100}%`, transformOrigin: "0 0", transform: cursorTransform(box.current?.getBoundingClientRect().width, shown.display.width, cursor.shape) }}
                />
              ) : null}
              {state.phase === "waiting" ? <span className="screen__wait" data-remote-waiting>{state.stills ? "Waiting for the first picture…" : "Connecting…"}</span> : null}
              {state.phase === "ended" ? <span className="screen__wait" role="status" data-remote-ended>{state.message ?? "The screen stopped."}</span> : null}
              <textarea
                ref={keys} aria-label={`The keyboard for ${name}'s screen`} autoComplete="off" autoCorrect="off" spellCheck={false} tabIndex={-1} data-remote-keys style={HIDDEN_KEYS}
                onBlur={() => viewer?.releaseAll()}
                onKeyDown={(e) => {
                  if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (viewer?.keyDown(e.code, e)) e.preventDefault();
                }}
                onKeyUp={(e) => { if (viewer?.keyUp(e.code, e)) e.preventDefault(); }}
                onCompositionStart={() => { composing.current = true; }}
                onCompositionEnd={(e) => { composing.current = false; if (e.data) viewer?.text(e.data); e.currentTarget.value = ""; }}
                onInput={(e) => {
                  // Text that came without a key (dictation, an emoji picker): a key press already typed its own character.
                  const ie = e.nativeEvent as InputEvent;
                  if (!composing.current && ie.inputType === "insertText" && typeof ie.data === "string") viewer?.text(ie.data);
                  if (!composing.current) e.currentTarget.value = "";
                }}
                onPaste={(e) => { e.preventDefault(); void viewer?.paste(pastedOf(e.clipboardData)); }}
              />
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }} data-remote-bar>
              {state.phase === "ended" || numbers === undefined ? <span role="status">{state.phase === "ended" ? "" : `Watching ${name}'s screen.`}</span> : (
                <span className="muted" data-screen-numbers style={{ fontVariantNumeric: "tabular-nums" }}>
                  {numbersLine(numbers)}{limitLine(numbers) !== undefined && !state.relayed ? <><br />{limitLine(numbers)}</> : null}
                </span>
              )}
              {!controlling && state.phase !== "ended" ? <button type="button" className="text-button" data-screen-take onClick={() => { setControlling(true); keys.current?.focus(); }}>Take over</button> : null}
              {controlling && state.phase !== "ended" ? <><span role="status" data-screen-control>{IN_CONTROL}</span><button type="button" className="text-button" data-screen-give-back onClick={() => { viewer?.releaseAll(); setControlling(false); }}>Only watch</button></> : null}
              <button type="button" className="text-button" data-remote-stop onClick={() => void stop()}>{state.phase === "ended" ? "Back" : "Stop watching"}</button>
            </div>
          </>
        ) : null}
      </section>
    </aside>
  );
}
