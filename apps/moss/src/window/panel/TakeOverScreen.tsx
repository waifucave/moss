// The bot's browser tab in the side panel, which the person can take over (the owner's ruling of 2026-12-10): the picture
// of the page is the same inert frame, and now a press, the wheel, a key or typed text on it goes to the tab as the person's own
// input (`takeover.ts` maps it, main checks it and sends it to the engine). Taking holds the tab, so the bot's commands on
// it wait and the bot is told; "Give back" lets it go and the bot is told again. A move over the page sends nothing until
// the person has the tab, and a given-back tab stays given back until the next press.
//
// Only drawn when main serves the take-over port for this picture; any other picture, and a main that serves none, keeps the
// watch-only screen (`SidePanel.tsx`). The keyboard's and the IME's target is a hidden text field inside the screen, focused by
// the first press, which is the only way text reaches a page that is only a picture.
import { useEffect, useRef, useState } from "react";
import type { TabInputEvent } from "@waifucave/moss-protocol";
import type { PictureRow } from "../../shared/view";
import { OPENSKY_LOGO } from "../conversation/openskyLogo";
import { imeEvent, keyEvents, mouseEvent, takes, wheelEvent, type Frame, type KeyLike, type TabTakeOver, type TakeOverTab } from "./takeover";

/** At most one move this often while the person has the tab. */
export const MOVE_EVERY_MS = 30;

/** What a key event says, from React's synthetic one (which doesn't carry `isComposing`; the native one does). */
const keyOf = (e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean; keyCode: number; nativeEvent: KeyboardEvent }): KeyLike =>
  ({ key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, keyCode: e.keyCode, isComposing: e.nativeEvent.isComposing });

const HIDDEN_KEYS = { position: "absolute", left: 0, top: 0, width: 2, height: 20, opacity: 0, border: 0, padding: 0, resize: "none", outline: "none", pointerEvents: "none" } as const;

/** Under the picture: what the bot does there, as a person would say it, and OpenSky's logo, what it works the screen with. */
export function ScreenFoot({ doing, state }: { doing: string; state?: true }) {
  return <p className="screen__foot"><span {...(state === true ? { role: "status", "data-take-over-state": "" } : {})}>{doing}</span><img src={OPENSKY_LOGO} alt="OpenSky" width={24} height={24} draggable={false} /></p>;
}

export function TakeOverScreen(props: { port: TabTakeOver; picture: PictureRow; tab: TakeOverTab; frame: string | undefined; name: string; /** What the bot does there, in a few words. */ doing: string; now?: () => number }) {
  const { port, picture, tab, name } = props;
  const now = props.now ?? Date.now;
  const [held, setHeld] = useState(tab.held);
  const [said, setSaid] = useState<string | undefined>(undefined);
  const view = useRef<HTMLDivElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  /** The person has the tab (the engine said so, or this window's own input just took it). */
  const holding = useRef(tab.held);
  const pressed = useRef(false);
  const lastMove = useRef(-Infinity);
  const composing = useRef(false);
  const id = tab.tab;

  useEffect(() => { holding.current = tab.held; setHeld(tab.held); }, [id, tab.held]);
  useEffect(() => port.onHeld((changed, now2) => {
    if (changed !== id) return;
    holding.current = now2;
    if (!now2) pressed.current = false;
    setHeld(now2);
  }), [port, id]);

  const frameOf = (): Frame | undefined => {
    const el = view.current;
    if (el === null) return undefined;
    const r = el.getBoundingClientRect();
    return { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, width: picture.width, height: picture.height };
  };
  const send = (events: readonly (TabInputEvent | undefined)[]): void => {
    const real = events.filter((e): e is TabInputEvent => e !== undefined);
    if (real.length === 0) return;
    if (real.some(takes)) { holding.current = true; setHeld(true); setSaid(undefined); }
    port.input(id, real);
  };

  // While the person has the tab, the wheel needs `preventDefault` (the page behind must not scroll), which React's own wheel listener, passive, cannot do.
  const onWheel = useRef<(e: WheelEvent) => void>(() => {});
  onWheel.current = (e) => {
    // Over a tab nobody has, the wheel is the panel's own scroll: it takes nothing and the page behind scrolls as usual.
    if (!holding.current) return;
    e.preventDefault();
    const f = frameOf();
    if (f !== undefined) send([wheelEvent(f, e)]);
  };
  useEffect(() => {
    const el = view.current;
    if (el === null) return;
    const fn = (e: WheelEvent): void => onWheel.current(e);
    el.addEventListener("wheel", fn, { passive: false });
    return () => el.removeEventListener("wheel", fn);
  }, []);

  const giveBack = async (): Promise<void> => {
    const ok = await port.giveBack(id).catch(() => false);
    if (ok) {
      holding.current = false;
      pressed.current = false;
      setHeld(false);
      setSaid(undefined);
      keys.current?.blur();
    } else setSaid(`${name}'s tab wasn't given back. Try again.`);
  };

  return (
    <>
      <div
        ref={view} className={`screen__view ma2-takeover${held ? " is-held" : ""}`} role="group" aria-label={`${name}'s browser tab${held ? ", you have it" : ", click to take it over"}`}
        data-take-over data-held={held ? "true" : "false"} data-tab={id} style={{ aspectRatio: `${picture.width} / ${picture.height}`, position: "relative", cursor: "pointer" }}
        onPointerDown={(e) => {
          e.preventDefault();
          try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* a pointer that is gone */ }
          keys.current?.focus();
          const f = frameOf();
          pressed.current = true;
          if (f !== undefined) send([mouseEvent(f, "down", e)]);
        }}
        onPointerUp={(e) => {
          pressed.current = false;
          const f = frameOf();
          if (f !== undefined && holding.current) send([mouseEvent(f, "up", e)]);
        }}
        onPointerMove={(e) => {
          if (!holding.current && !pressed.current) return;
          const t = now();
          if (t - lastMove.current < MOVE_EVERY_MS) return;
          lastMove.current = t;
          const f = frameOf();
          if (f !== undefined) send([mouseEvent(f, "move", e)]);
        }}
        onPointerLeave={(e) => {
          if (!holding.current) return;
          const f = frameOf();
          if (f !== undefined) send([mouseEvent(f, "leave", e)]);
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {props.frame !== undefined ? <img src={props.frame} alt="" draggable={false} style={{ pointerEvents: "none" }} /> : <span className="screen__wait">Connecting…</span>}
        <textarea
          ref={keys} aria-label={`The keyboard for ${name}'s browser tab`} autoComplete="off" autoCorrect="off" spellCheck={false} tabIndex={-1} data-take-over-keys style={HIDDEN_KEYS}
          onKeyDown={(e) => {
            if (!holding.current) return;
            const cmd = e.ctrlKey || e.metaKey;
            if (cmd && e.key.toLowerCase() === "v") return;
            if (composing.current) return;
            const evs = keyEvents("down", keyOf(e));
            if (evs.length > 0) { e.preventDefault(); send(evs); }
          }}
          onKeyUp={(e) => {
            if (!holding.current || composing.current) return;
            const evs = keyEvents("up", keyOf(e));
            if (evs.length > 0) { e.preventDefault(); send(evs); }
          }}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={(e) => { composing.current = false; if (holding.current) send([imeEvent(e.data ?? "")]); e.currentTarget.value = ""; }}
          onInput={(e) => {
            const ie = e.nativeEvent as InputEvent;
            // Text that came without a key the panel sent on (an emoji picker, dictation).
            if (holding.current && !composing.current && ie.inputType === "insertText" && typeof ie.data === "string") send([imeEvent(ie.data)]);
            if (!composing.current) e.currentTarget.value = "";
          }}
          onPaste={(e) => e.preventDefault()}
        />
      </div>
      <ScreenFoot doing={said ?? (held ? `${name} waits until you give it back.` : props.doing)} {...(said !== undefined || held ? { state: true } : {})} />
      <button type="button" className="screen__take" {...(held ? { "data-give-back": "" } : { "data-take": "" })} onClick={() => { if (held) { void giveBack(); return; } void port.take?.(id); keys.current?.focus(); }}>{held ? "Give back" : "Take over"}</button>
    </>
  );
}
