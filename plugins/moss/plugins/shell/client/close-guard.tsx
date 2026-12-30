// A guard before a panel that holds unsaved work closes. The core already knows which frames hold (`useHoldAwake` in the
// frame, `held` per mount in the main process, told to the parent document as `child-hold`, a frame under it counted for
// the ones above): this reads that same notice, so there is no second idea of "dirty". The shell hears it for its own
// frames (each panel's), and a panel's frame carries its mount id (`data-moss-mount`), which is how a panel's element is
// matched to a hold.
import { Answer, Answers } from "@waifucave/moss-plugin-sdk/answers";
import { useDims, useLayerMessage } from "@waifucave/moss-plugin-sdk/ui";
import { Component, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { S } from "./strings";

type Held = { current: Map<string, { kept: boolean }> };

/** Hears the core's hold notices into `held`. Draws nothing. */
function HeldFeed({ held }: { held: Held }) {
  useLayerMessage((m) => {
    if (m.type === "child-hold") {
      // A hold whose work comes back by itself (`survivesQuit`) keeps its frame awake but is nothing to ask about.
      if (m.held && m.survivesQuit !== true) held.current.set(m.child, { kept: m.kept !== undefined });
      else held.current.delete(m.child);
    } else if (m.type === "child-gone" || m.type === "child-reload") held.current.delete(m.child);
  });
  return null;
}

/** With no UI runtime in the document (a part mounted alone) nothing can hold: the feed fails to start, and this keeps
 *  that to itself, so a close goes ahead at once. Under a real runtime the feed never throws. */
class NoRuntime extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The shell's frames that hold unsaved work now, from the core's notices. A frame reloading or gone holds nothing.
 *  `feed` is what to render once, beside the part that asks. */
export function useHeldFrames(): { holdsUnder(el: Element | null | undefined, kept?: true): boolean; feed: ReactNode } {
  const held = useRef(new Map<string, { kept: boolean }>());
  return {
    feed: (
      <NoRuntime>
        <HeldFeed held={held} />
      </NoRuntime>
    ),
    holdsUnder(el, kept) {
      if (el === null || el === undefined || held.current.size === 0) return false;
      const frames = [...(el.hasAttribute("data-moss-mount") ? [el] : []), ...el.querySelectorAll("[data-moss-mount]")];
      return frames.some((f) => { const h = held.current.get(f.getAttribute("data-moss-mount") ?? ""); return h !== undefined && (kept === undefined || h.kept); });
    },
  };
}

/** The question: neutral, "Keep open" is the default and has the focus; Escape keeps it open too. */
export function CloseConfirm({ title, leave = false, words, onKeep, onClose }: { title: string; /** Its own question and what the press that closes says. */ words?: { text: string; close: string }; /** The question is about leaving the tab, not closing the panel. */ leave?: boolean; onKeep: () => void; onClose: () => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  const anyway = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keep.current?.focus();
    return () => {
      if (opener !== null && opener.isConnected) opener.focus();
    };
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onKeep();
    } else if (e.key === "Tab") {
      // Two buttons: the focus stays between them.
      e.preventDefault();
      (document.activeElement === keep.current ? anyway : keep).current?.focus();
    }
  };
  useDims();
  return (
    <div className="cl-confirm" data-close-confirm="" onKeyDown={onKeyDown}>
      <div className="cl-confirm__box" role="alertdialog" aria-modal="true" aria-labelledby="cl-confirm-text">
        <p className="cl-confirm__text" id="cl-confirm-text">{words?.text ?? (leave ? S.unsavedLeave(title) : S.unsavedClose(title))}</p>
        <Answers>
          <Answer ref={keep} onPress={onKeep}>{S.keepOpen}</Answer>
          {/* No key: what isn't saved is gone with it. */}
          <Answer ref={anyway} main onPress={onClose}>{words?.close ?? (leave ? S.leaveAnyway : S.closeAnyway)}</Answer>
        </Answers>
      </div>
    </div>
  );
}

/** Asks before something that removes a frame goes ahead, when that frame (or a frame under it) holds unsaved work.
 *  `request` goes ahead at once when nothing under `el` holds; else it shows the question, and "Close anyway" goes ahead
 *  (the frame's removal clears its hold in the core). `dialog` is what to render, once, beside the part that asks. */
export function useCloseGuard(): {
  /** `kept`: work that has its copy (`useHoldAwake`'s `kept`), which its part lets go when it is told that the person closes it. */
  holds(el: Element | null | undefined, kept?: true): boolean;
  request(title: string, el: Element | null | undefined, proceed: () => void, opts?: { leave?: boolean }): void;
  /** The question stands over the window now. */
  asking: boolean;
  dialog: ReactNode;
} {
  const frames = useHeldFrames();
  const [asking, setAsking] = useState<{ title: string; leave: boolean; proceed: () => void } | undefined>(undefined);
  return {
    asking: asking !== undefined,
    holds: frames.holdsUnder,
    request(title, el, proceed, opts) {
      if (frames.holdsUnder(el)) setAsking({ title, leave: opts?.leave === true, proceed });
      else proceed();
    },
    dialog: (
      <>
        {frames.feed}
        {asking === undefined ? null : (
          <CloseConfirm
            title={asking.title}
            leave={asking.leave}
            onKeep={() => setAsking(undefined)}
            onClose={() => {
              const go = asking.proceed;
              setAsking(undefined);
              go();
            }}
          />
        )}
      </>
    ),
  };
}
