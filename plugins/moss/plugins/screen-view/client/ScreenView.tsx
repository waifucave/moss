import { saidWords } from "@waifucave/moss-plugin-sdk/ui";
import { said as inWords, windowText } from "./window-text";
// Another of the person's computers' screens, watched and driven: the ONE view of MOSS Code's Screen panel (`ScreenPanel`, a plugin's part) and of
// MOSS's Screen tab (`apps/moss`, `EnvironmentScreen`). The app gives it its way to the engine (`ScreenSources`); everything a person sees is here.
// A press on a computer opens its live view (the engine counts the press); one with several displays lists them under it, each opened the same way. The picture is the
// shared viewer's (H.264 through WebCodecs, or still pictures on a slow relay, which the view says); the pointer, wheel, keys and typed text go to the
// computer as the person's own input in the display's points. What is held is let go when the focus leaves or the view is hidden, and the session ends
// on both computers when the view goes away.
import { cursorTransform, displayPoint, IN_CONTROL, limitLine, numbersLine, pastedOf, RELAY_NOTICE, sessionLine, wheelPixels, type CursorShape, type Picture, type ViewerNumbers, type ViewerState } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { SoundMenu } from "./SoundMenu";
import type { Listed, SessionHooks, SessionView, Started } from "./session";
import type { Display, Environment, ScreenEntryProps } from "./types";

/** The app's way to the person's other computers. Keep one object for the view's life: a new one reads the lists again. */
export interface ScreenSources {
  /** The person's computers, with how each is reached (`computers.list`). */
  computers(): Promise<Environment[]>;
  /** Watches that display, or, with none named, the only one; with none or several the answer is what the computer said of them. */
  start(computer: string, display: Display | undefined, hooks: SessionHooks, main?: true): Promise<Started | Listed>;
}

export interface ScreenViewProps {
  /** Missing: this app can't watch other computers, which the view says. */
  sources: ScreenSources | undefined;
  /** The panel's header row, where the view draws its title; without one it has a row of its own. */
  header?: HTMLElement | null;
  /** A computer picked elsewhere (Settings' Watch); `n` changes with each press. */
  pick?: { computer: string; display?: Pick<Display, "id" | "width" | "height" | "os">; n: number };
  /** Hears which screen is shown, and none once it isn't. */
  onShown?: NonNullable<ScreenEntryProps["props"]>["onShown"];
  /** The screen floats in a small window of its own: this view ends its own watching. */
  floating?: boolean;
  /** The view is drawn but out of sight (another tab in front): it lets go of what is held and stops decoding. */
  hidden?: boolean;
  /** The screen is taken over from who works on it, by the press that brought this view: it opens on `pick`'s main display, `take` is asked with that computer's name
   *  for the watch, and only once it said yes does anything go there. Its words and its buttons are the page's around it. `gone`: it couldn't be, or it is over. */
  hold?: { take(stream: string): Promise<boolean>; gone(why: "refused" | "over"): void };
  hooks?: Partial<SessionHooks>;
}

const LIST_EVERY_MS = 10_000;
const HIDDEN_KEYS = { position: "absolute", left: 0, top: 0, width: 2, height: 20, opacity: 0, border: 0, padding: 0, resize: "none", outline: "none", pointerEvents: "none" } as const;
const label = (d: Display): string => `${d.main ? windowText("moss.screen-view.dynamic.primary") : windowText("moss.screen-view.dynamic.display")} ${d.width} by ${d.height}`;

/** Whether he wants to hear the computers he watches: yes, until he mutes one; kept on this computer. */
const MUTED = "moss/screen-view.muted";
const wantsSound = (): boolean => { try { return localStorage.getItem(MUTED) === null; } catch { return true; } };
const keepSound = (on: boolean): void => { try { if (on) localStorage.removeItem(MUTED); else localStorage.setItem(MUTED, "1"); } catch { /* not kept */ } };

export function ScreenView({ sources, header = null, pick, onShown, floating = false, hidden = false, hold, hooks }: ScreenViewProps) {
  const [computers, setComputers] = useState<Environment[] | undefined>(undefined);
  const [computer, setComputer] = useState<string | undefined>(undefined);
  /** The displays of the computer pressed, when it has several. */
  const [displays, setDisplays] = useState<Display[]>([]);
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
  const opening = useRef(false);

  const listComputers = useCallback(() => {
    if (sources === undefined) return;
    void sources.computers().then((all) => setComputers(all.filter((c) => c.link !== "self")), () => setComputers([]));
  }, [sources]);
  useEffect(() => { listComputers(); }, [listComputers]);

  // While the list is what is seen it is read again now and then, so it needs no press to be right.
  const listing = shown === undefined && !hidden;
  useEffect(() => {
    if (!listing) return;
    const t = setInterval(() => { if (!document.hidden) listComputers(); }, LIST_EVERY_MS);
    return () => clearInterval(t);
  }, [listing, listComputers]);

  // The view goes away with the panel: the session ends on both computers.
  useEffect(() => {
    gone.current = false;
    return () => { gone.current = true; void viewRef.current?.close(); viewRef.current = undefined; };
  }, []);

  // A hidden panel or window lets go of what is held and stops decoding; the focus leaving does too.
  useEffect(() => {
    const onVis = (): void => { const v = viewRef.current?.viewer; if (document.hidden || hidden) v?.hide(); else v?.show(); };
    onVis();
    const onBlur = (): void => viewRef.current?.viewer.releaseAll();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("blur", onBlur);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("blur", onBlur); };
  }, [hidden, shown]);

  const draw = (p: Picture): void => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (c === null || c === undefined || ctx === null || ctx === undefined) return;
    if (c.width !== p.width || c.height !== p.height) { c.width = p.width; c.height = p.height; }
    ctx.drawImage(p.image, 0, 0);
  };

  // Watching is the live view from the first second; taking over only adds the pointer and the keyboard, on the same view.
  const watch = async (name: string, d?: Display): Promise<void> => {
    if (sources === undefined || opening.current) return;
    opening.current = true;
    setStarting(true);
    setComputer(name);
    if (d === undefined) { setDisplays([]); setAway([]); }
    setControlling(false);
    setSaid(undefined);
    const r = await sources.start(name, d, { draw, onState: setState, onCursor: setCursor, onNumbers: setNumbers, ...hooks }, ...(hold === undefined ? [] as const : [true] as const));
    opening.current = false;
    setStarting(false);
    if (hold !== undefined && (!r.ok || "displays" in r)) { if (!gone.current) hold.gone("refused"); return; }
    if (!r.ok) { setSaid(r.why.startsWith(name) ? saidWords(r.why) : `${name} — ${saidWords(r.why)}`); return; }
    if (r.away !== undefined) setAway(r.away);
    if ("displays" in r) {
      setDisplays(r.displays);
      if (r.displays.length === 0) setSaid(r.reason === undefined ? windowText("moss.screen-view.dynamic.noDisplay", { name }) : r.reason.startsWith(name) ? r.reason : `${name} — ${r.reason}`);
      return;
    }
    if (gone.current) { void r.view.close(); return; }
    viewRef.current = r.view;
    r.view.viewer.setSound(wantsSound());
    setState(r.view.viewer.state);
    setShown({ computer: name, display: r.display, view: r.view });
    if (hold === undefined) return;
    const has = r.view.stream !== undefined && await hold.take(r.view.stream);
    if (gone.current) return;
    if (!has) { await stop(); hold.gone("refused"); return; }
    setControlling(true);
    keys.current?.focus();
  };
  // Held, it ends with the watch: the one who works there has the screen back.
  const over = hold !== undefined && shown !== undefined && state?.phase === "ended";
  useEffect(() => { if (over) hold?.gone("over"); }, [over]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = async (): Promise<void> => {
    const v = viewRef.current;
    viewRef.current = undefined;
    setShown(undefined); setState(undefined); setCursor(undefined); setNumbers(undefined);
    await v?.close();
  };

  // Picked elsewhere, by a press there: it opens, and what was watched before ends, unless it is the same computer.
  useEffect(() => {
    if (pick === undefined || shown?.computer === pick.computer) return;
    void stop();
    void watch(pick.computer, pick.display as Display | undefined);
  }, [pick?.n]);

  // The panel's sign floats what is shown here; once it floats, that window watches it and this view doesn't.
  const showing = shown !== undefined && state?.phase !== "ended" ? shown : undefined;
  const tell = useRef(onShown);
  tell.current = onShown;
  useEffect(() => {
    tell.current?.(showing === undefined ? undefined : { computer: showing.computer, display: { id: showing.display.id, width: showing.display.width, height: showing.display.height, ...(showing.display.os !== undefined ? { os: showing.display.os } : {}) } });
  }, [showing]);
  useEffect(() => () => tell.current?.(undefined), []);
  useEffect(() => { if (floating) void stop(); }, [floating]);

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
  // What is said for a moment lies over the picture's lower edge, as on the phones: the picture and the buttons stay where they are. What lasts covers
  // none of it, for what must be seen to act may be right there (a taskbar, a lock screen's password field): the relay's line, known from the start,
  // stands above the picture, and that the screen is locked and the computer's own lasting line stand in the numbers' place beside the buttons.
  const line = (text: string | undefined, kind: "brief" | "lasts") => shown && text !== undefined && state?.phase !== "ended" ? <p role="status" data-screen-notice={kind}>{shown.computer} — {inWords(text)}</p> : null;
  const lasting = line(state?.lasting, "lasts");
  const notices = shown && state ? <div className="cl-screen__notices">{line(state.notice, "brief")}</div> : null;
  const title = <span className="cl-screen__title">{shown !== undefined ? windowText("moss.screen-view.named.screenOf", { computer: shown.computer }) : windowText("moss.screen-view.ui.screen")}</span>;
  return (
    <div className="cl-screen-panel" data-screen-panel>
      {hold !== undefined ? null : header ? createPortal(<div className="cl-panel__head-own cl-screen-panel__head-own">{title}</div>, header) : <div className="cl-screen-panel__head">{title}</div>}
      {sources === undefined ? <p className="cl-screen__note" data-screen-note>{windowText("moss.screen-view.ui.remoteScreensArenTAvailableHere")}</p> : null}
      {floating ? <p className="cl-screen__note" role="status" data-screen-floating>{windowText("moss.screen-view.ui.itIsInTheSmallWindowNow")}</p> : null}
      {hold !== undefined && shown === undefined ? <div className="cl-screen__view" data-screen-opening><span className="cl-screen__over">{windowText("moss.screen-view.ui.connecting")}</span></div> : null}
      {hold === undefined && shown === undefined && sources !== undefined && !floating ? (
        <div className="cl-screen__picker" data-screen-picker>
          {computers === undefined ? <p className="cl-screen__note">{windowText("moss.screen-view.ui.readingYourEnvironments")}</p> : computers.length === 0 ? <p className="cl-screen__note" data-screen-none>{windowText("moss.screen-view.ui.youHaveNoOtherEnvironmentToWatch")}</p> : (
            <ul className="cl-screen__list" aria-label={windowText("moss.screen-view.ui.yourEnvironments")}>
              {computers.map((c) => (
                <li key={c.name}>
                  <button type="button" className="cl-screen__row" data-computer={c.name} disabled={starting || c.state !== "online" || !c.hasDisplay} onClick={() => void watch(c.name)}>
                    <span>{c.name}</span>
                    <span className="cl-screen__state">{c.state !== "online" ? windowText("moss.screen-view.ui.off") : !c.hasDisplay ? windowText("moss.screen-view.ui.noDisplay") : starting && computer === c.name ? windowText("moss.screen-view.ui.opening") : ""}</span>
                  </button>
                  {computer === c.name && displays.length > 0 ? (
                    <ul className="cl-screen__list cl-screen__displays" aria-label={windowText("moss.screen-view.named.displays", { name: c.name })} data-screen-displays>
                      {displays.map((d) => (
                        <li key={d.id}><button type="button" className="cl-screen__row" data-display={d.id} disabled={starting} onClick={() => void watch(c.name, d)}>{label(d)}</button></li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          {said !== undefined ? (
            <div className="cl-screen__said">
              <p className="cl-screen__note" role="status" data-screen-said>{said}</p>
              {computer !== undefined ? <button type="button" className="cl-screen__button" data-screen-again disabled={starting} onClick={() => { listComputers(); void watch(computer); }}>{windowText("moss.screen-view.ui.tryAgain")}</button> : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {shown !== undefined && state !== undefined ? (
        <>
          {state.relayed ? <p className="cl-screen__note" role="status" data-relay-notice>{inWords(RELAY_NOTICE)}</p> : null}
          <div
            ref={box} className="cl-screen__view" role="group" aria-label={(controlling ? windowText("moss.screen-view.named.control", { computer: shown.computer }) : windowText("moss.screen-view.named.watch", { computer: shown.computer }))} data-screen-view data-phase={state.phase}
            style={{ aspectRatio: `${shown.display.width} / ${shown.display.height}`, "--cl-screen-ratio": shown.display.width / shown.display.height } as CSSProperties}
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
            {notices}
            {cursor?.shape !== undefined ? (
              <img
                alt="" draggable={false} src={`data:image/png;base64,${cursor.shape.png}`} className="cl-screen__cursor" data-screen-cursor
                style={{ left: `${(cursor.x / shown.display.width) * 100}%`, top: `${(cursor.y / shown.display.height) * 100}%`, transformOrigin: "0 0", transform: cursorTransform(box.current?.getBoundingClientRect().width, shown.display.width, cursor.shape) }}
              />
            ) : null}
            {state.phase === "waiting" ? <span className="cl-screen__over" data-screen-waiting>{state.stills ? windowText("moss.screen-view.ui.waitingForTheFirstPicture") : windowText("moss.screen-view.ui.connecting")}</span> : null}
            {state.phase === "ended" ? <span className="cl-screen__over" role="status" data-screen-ended>{state.message ?? windowText("moss.screen-view.ui.theScreenStopped")}</span> : null}
            <textarea
              ref={keys} className="cl-screen__keys" aria-label={windowText("moss.screen-view.named.keyboard", { computer: shown.computer })} autoComplete="off" autoCorrect="off" spellCheck={false} tabIndex={-1} data-screen-keys style={HIDDEN_KEYS}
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
          {hold !== undefined ? lasting : <div className="cl-screen__bar" data-screen-bar>
            <div className="cl-screen__numbers">
              {state.session !== undefined && state.phase === "live" ? <span role="status" data-screen-session={state.session}>{inWords(sessionLine(state.session, controlling))}</span> : null}
              {lasting ?? (state.session !== undefined && state.phase === "live" ? null
                : state.phase === "ended" || numbers === undefined ? <span role="status">{state.phase === "ended" ? "" : windowText("moss.screen-view.named.watching", { computer: shown.computer })}</span> : (
                <span className="cl-screen__measured" data-screen-numbers data-fps={numbers.fps.toFixed(1)} data-delay={numbers.delayMs} data-limit={numbers.limit}>
                  <span>{numbersLine(numbers).split(" · ").map(inWords).join(" · ")}</span>
                  {limitLine(numbers) !== undefined && !state.relayed ? <span className="cl-screen__limit">{inWords(limitLine(numbers)!)}</span> : null}
                </span>
              ))}
            </div>
            <span className="cl-screen__controls">
              {!controlling && state.phase !== "ended" ? <button type="button" className="cl-screen__button" data-screen-take onClick={() => { setControlling(true); keys.current?.focus(); }}>{windowText("moss.screen-view.ui.takeOver")}</button> : null}
              {controlling && state.phase !== "ended" ? <><span role="status" data-screen-control>{inWords(IN_CONTROL)}</span><button type="button" className="cl-screen__button" data-screen-give-back onClick={() => { viewer?.releaseAll(); setControlling(false); }}>{windowText("moss.screen-view.ui.onlyWatch")}</button></> : null}
              {state.sound === undefined || state.phase === "ended" ? null : state.soundFrom !== undefined ? (
                <SoundMenu
                  on={state.sound === "on"} choice={state.soundFrom} onHear={(of) => { keepSound(true); shown?.view.viewer.hear(of); }} onNone={() => { keepSound(false); shown?.view.viewer.setSound(false); }}
                  onClosed={() => { if (controlling) setTimeout(() => keys.current?.focus()); }}
                />
              ) : <button type="button" className="cl-screen__button" data-screen-sound={state.sound} onClick={() => { const on = state.sound === "off"; keepSound(on); shown?.view.viewer.setSound(on); if (controlling) keys.current?.focus(); }}>{state.sound === "on" ? windowText("moss.screen-view.ui.mute") : windowText("moss.screen-view.ui.sound")}</button>}
              <button type="button" className="cl-screen__button" data-screen-stop onClick={() => void stop()}>{state.phase === "ended" ? windowText("moss.screen-view.ui.back") : windowText("moss.screen-view.ui.stopWatching")}</button>
            </span>
          </div>}
          {hold === undefined && away.length > 0 ? (
            <div className="cl-screen__away" data-screen-away>
              <span>{windowText("moss.screen-view.ui.whenNoOneIsThere")}</span>
              <ul>{away.map((line) => <li key={line}>{line}</li>)}</ul>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
