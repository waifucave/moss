// The screen panel: another of the person's computers' screens, watched and driven from MOSS Code (the owner's ruling: remote control is built in,
// and a plugin may restyle it, the way the Browser panel is built). The person picks a computer (`computers.read`) and a display, presses Watch
// (the engine counts the press), and the live view fills the panel. The picture is the shared viewer's (H.264 through WebCodecs, or still pictures
// on a slow relay, which the panel says); the pointer, wheel, keys and typed text go to the computer as the person's own input in the display's
// points. What is held is let go when the focus leaves or the panel is hidden, and the session ends on both computers when the panel goes away.
import { usePluginApi, useCore } from "@waifucave/moss-plugin-sdk/ui";
import { cursorTransform, displayPoint, IN_CONTROL, limitLine, numbersLine, pastedOf, RELAY_NOTICE, sessionLine, wheelPixels, type CursorShape, type Picture, type ViewerNumbers, type ViewerState } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { readDisplays, startSession, type SessionHooks, type SessionView } from "./session";
import type { Core, Display, ScreenEntryProps, Streams } from "./types";

/** What the panel needs of the app, given by the plugin API and the core client; a test or another host gives its own. */
export interface ScreenSources {
  core?: Core;
  streams?: Streams;
  /** The person's computers, with how each is reached (`computers.list`). */
  computers?: () => Promise<{ name: string; state: string; hasDisplay: boolean; link?: string }[]>;
  hooks?: Partial<SessionHooks>;
}

const HIDDEN_KEYS = { position: "absolute", left: 0, top: 0, width: 2, height: 20, opacity: 0, border: 0, padding: 0, resize: "none", outline: "none", pointerEvents: "none" } as const;
const label = (d: Display): string => `${d.main ? "Main display" : "Display"} ${d.width} by ${d.height}`;

export function ScreenPanel({ props, sources }: ScreenEntryProps & { sources?: ScreenSources }) {
  const api = usePluginApi();
  const coreClient = useCore();
  const core = sources?.core ?? coreClient;
  const streams = sources?.streams ?? api?.streams;
  const header = props?.header ?? null;
  const [computers, setComputers] = useState<{ name: string; state: string; hasDisplay: boolean; link?: string }[] | undefined>(undefined);
  const [computer, setComputer] = useState<string | undefined>(undefined);
  const [revision, refresh] = useState(0);
  const [displays, setDisplays] = useState<Display[] | { why: string } | undefined>(undefined);
  const [away, setAway] = useState<string[]>([]);
  const [controlling, setControlling] = useState(false);
  const [starting, setStarting] = useState(false);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState<{ computer: string; display: Display; view: SessionView } | undefined>(undefined);
  const [state, setState] = useState<ViewerState | undefined>(undefined);
  const [cursor, setCursor] = useState<{ x: number; y: number; shape?: CursorShape } | undefined>(undefined);
  const [numbers, setNumbers] = useState<ViewerNumbers | undefined>(undefined);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const viewRef = useRef<SessionView | undefined>(undefined);
  const gone = useRef(false);

  const listComputers = useCallback(() => {
    const list = sources?.computers ?? (api?.computers?.list as (() => Promise<{ name: string; state: string; hasDisplay: boolean; link?: string }[]>) | undefined);
    if (list === undefined) return;
    void list().then((all) => setComputers(all.filter((c) => c.link !== "self")), () => setComputers([]));
  }, [api, sources?.computers]);
  useEffect(() => { listComputers(); }, [listComputers]);

  // The displays of the computer picked.
  useEffect(() => {
    setDisplays(undefined);
    setSaid(undefined);
    if (computer === undefined || core === undefined) return;
    let live = true;
    void readDisplays(core, computer).then((r) => {
      if (!live) return;
      setAway(r.ok ? r.away ?? [] : []);
      setDisplays(r.ok ? (r.displays.length > 0 ? r.displays : { why: r.reason ?? `${computer} has no display to watch.` }) : { why: r.why });
    });
    return () => { live = false; };
  }, [core, computer, revision]);

  // The view goes away with the panel: the session ends on both computers.
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; void viewRef.current?.close(); viewRef.current = undefined; };
  }, []);

  // A hidden panel or window lets go of what is held and stops decoding; the focus leaving does too.
  useEffect(() => {
    const onVis = (): void => { const v = viewRef.current?.viewer; if (document.hidden) v?.hide(); else v?.show(); };
    const onBlur = (): void => viewRef.current?.viewer.releaseAll();
    document.addEventListener("visibilitychange", onVis);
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
  const watch = async (d: Display): Promise<void> => {
    if (core === undefined || streams === undefined || computer === undefined || starting) return;
    setStarting(true);
    setControlling(false);
    setSaid(undefined);
    const r = await startSession({ core, streams, ...(api?.plugin?.id !== undefined ? { plugin: api.plugin.id } : {}) }, computer, d, { draw, onState: setState, onCursor: setCursor, onNumbers: setNumbers, ...sources?.hooks });
    setStarting(false);
    if (!r.ok) { setSaid(r.why); return; }
    if (gone.current) { void r.view.close(); return; }
    viewRef.current = r.view;
    setState(r.view.viewer.state);
    setShown({ computer, display: d, view: r.view });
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

  const viewer = controlling ? shown?.view.viewer : undefined;
  const title = <span className="cl-screen__title">{shown !== undefined ? `${shown.computer}'s screen` : "Screen"}</span>;
  return (
    <div className="cl-screen-panel" data-screen-panel>
      {header ? createPortal(<div className="cl-panel__head-own cl-screen-panel__head-own">{title}</div>, header) : <div className="cl-screen-panel__head">{title}</div>}
      {streams === undefined || core === undefined ? <p className="cl-screen__note" data-screen-note>Remote screens aren't available here.</p> : null}
      {shown === undefined && streams !== undefined && core !== undefined ? (
        <div className="cl-screen__picker" data-screen-picker>
          {computers === undefined ? <p className="cl-screen__note">Reading your computers…</p> : computers.length === 0 ? <p className="cl-screen__note" data-screen-none>You have no other computer to watch.</p> : (
            <ul className="cl-screen__list" aria-label="Your environments">
              {computers.map((c) => (
                <li key={c.name}>
                  <button type="button" className="cl-screen__computer" data-computer={c.name} aria-pressed={computer === c.name} disabled={starting || c.state !== "online" || !c.hasDisplay} onClick={() => setComputer(c.name)}>
                    <span>{c.name}</span>
                    <span className="cl-screen__state">{c.state !== "online" ? "Off" : c.hasDisplay ? "" : "No display"}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="cl-screen__button" disabled={starting} onClick={() => { listComputers(); refresh(n => n + 1); }}>Refresh</button>
          {computer !== undefined ? (
            <div className="cl-screen__displays" data-screen-displays>
              {displays === undefined ? <p className="cl-screen__note">Reading {computer}'s displays…</p> : null}
              {displays !== undefined && !Array.isArray(displays) ? <p className="cl-screen__note" role="status" data-screen-why>{displays.why.startsWith(computer) ? displays.why : `${computer} — ${displays.why}`}</p> : null}
              {Array.isArray(displays) ? (
                <ul className="cl-screen__list" aria-label={`${computer}'s displays`}>
                  {displays.map((d) => (
                    <li key={d.id} data-display={d.id}>
                      <span>{label(d)}</span>
                      <button type="button" className="cl-screen__button" data-watch disabled={starting} onClick={() => void watch(d)}>{starting ? "Opening…" : "Watch"}</button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {Array.isArray(displays) && away.length > 0 ? (
                <div className="cl-screen__away" data-screen-away>
                  <span>When no one is there</span>
                  <ul>{away.map((line) => <li key={line}>{line}</li>)}</ul>
                </div>
              ) : null}
              {said !== undefined ? <p className="cl-screen__note cl-screen__note--error" role="status" data-screen-said>{said}</p> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {shown !== undefined && state !== undefined ? (
        <>
          {state.relayed ? <p className="cl-screen__note" role="status" data-relay-notice>{RELAY_NOTICE}</p> : null}
          {state.session !== undefined && state.phase === "live" ? <p className="cl-screen__note" role="status" data-screen-session={state.session}>{sessionLine(state.session, controlling)}</p> : null}
          {state.notice !== undefined ? <p className="cl-screen__note" role="status" data-screen-notice>{shown.computer} — {state.notice}</p> : null}
          <div
            ref={box} className="cl-screen__view" role="group" aria-label={`${shown.computer}'s screen${controlling ? ", you can click and type on it" : ", viewing only"}`} data-screen-view data-phase={state.phase}
            style={{ aspectRatio: `${shown.display.width} / ${shown.display.height}` }}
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
            <canvas ref={canvas} className="cl-screen__canvas" />
            {cursor?.shape !== undefined ? (
              <img
                alt="" draggable={false} src={`data:image/png;base64,${cursor.shape.png}`} className="cl-screen__cursor" data-screen-cursor
                style={{ left: `${(cursor.x / shown.display.width) * 100}%`, top: `${(cursor.y / shown.display.height) * 100}%`, transformOrigin: "0 0", transform: cursorTransform(box.current?.getBoundingClientRect().width, shown.display.width, cursor.shape) }}
              />
            ) : null}
            {state.phase === "waiting" ? <span className="cl-screen__over" data-screen-waiting>{state.stills ? "Waiting for the first picture…" : "Connecting…"}</span> : null}
            {state.phase === "ended" ? <span className="cl-screen__over" role="status" data-screen-ended>{state.message ?? "The screen stopped."}</span> : null}
            <textarea
              ref={keys} className="cl-screen__keys" aria-label={`The keyboard for ${shown.computer}'s screen`} autoComplete="off" autoCorrect="off" spellCheck={false} tabIndex={-1} data-screen-keys style={HIDDEN_KEYS}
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
          <div className="cl-screen__bar" data-screen-bar>
            {state.phase === "ended" || numbers === undefined ? <span role="status">{state.phase === "ended" ? "" : `Watching ${shown.computer}'s screen.`}</span> : (
              <span className="cl-screen__numbers" data-screen-numbers data-fps={numbers.fps.toFixed(1)} data-delay={numbers.delayMs} data-limit={numbers.limit}>
                <span>{numbersLine(numbers)}</span>
                {limitLine(numbers) !== undefined && !state.relayed ? <span className="cl-screen__limit">{limitLine(numbers)}</span> : null}
              </span>
            )}
              {!controlling && state.phase !== "ended" ? <button type="button" className="cl-screen__button" data-screen-take onClick={() => { setControlling(true); keys.current?.focus(); }}>Take over</button> : null}
              {controlling && state.phase !== "ended" ? <><span role="status" data-screen-control>{IN_CONTROL}</span><button type="button" className="cl-screen__button" data-screen-give-back onClick={() => { viewer?.releaseAll(); setControlling(false); }}>Only watch</button></> : null}
            <button type="button" className="cl-screen__button" data-screen-stop onClick={() => void stop()}>{state.phase === "ended" ? "Back" : "Stop watching"}</button>
          </div>
        </>
      ) : null}
    </div>
  );
}
