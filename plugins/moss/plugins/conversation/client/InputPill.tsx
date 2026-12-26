import { useEffect, useState, type RefObject } from "react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { S } from "./strings";

export type InputQuestion = NonNullable<SessionView["inputQuestion"]>;

/** A long reply can fill several screens. Find the sentence inside its prose, across inline formatting;
 *  if the renderer changed its words the message itself remains a usable destination. */
export function questionTop(row: HTMLElement, sentence: string): number | undefined {
  const body = row.querySelector(".cl-conv-md");
  if (!body) return;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; at: number }[] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("pre, blockquote, button")) continue;
    nodes.push({ node, at: text.length });
    text += node.textContent;
  }
  const exact = text.indexOf(sentence);
  const pos = exact < 0 ? text.indexOf(sentence.replace(/[`*_~]/g, "")) : exact;
  if (pos < 0) return;
  const first = nodes.findLast((n) => n.at <= pos);
  if (!first) return;
  const range = document.createRange();
  range.setStart(first.node, pos - first.at);
  range.collapse(true);
  return range.getBoundingClientRect?.().top;
}

/** Permissions are pinned. A question or plan in the log takes precedence, and needs a shortcut only when out of sight. */
export function InputPill({ viewport, question, card, onGo, onDismiss }: {
  viewport: RefObject<HTMLElement | null>;
  question?: InputQuestion | undefined;
  card?: string | undefined;
  onGo: () => void;
  onDismiss: () => void;
}) {
  // The transcript follows the end in its own layout effect. Measure after that move, with a card hidden until then.
  const [direction, setDirection] = useState<"up" | "down" | "here">(card === undefined ? "up" : "here");
  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    // Looked up each time: the card may be drawn anew under the same key, and the old one, out of the page, would read as far above.
    const look = () => {
      const target = view.querySelector<HTMLElement>(card === undefined ? `[data-reply="${question?.seq}"]` : '[data-kind="question"][data-state="pending"]');
      if (!target) { setDirection("up"); return; }
      const area = view.getBoundingClientRect(), box = target.getBoundingClientRect();
      const style = getComputedStyle(view);
      const top = area.top + (parseFloat(style.scrollPaddingTop) || 0);
      const bottom = area.bottom - (parseFloat(style.scrollPaddingBottom) || 0);
      const below = bottom > top && box.top >= bottom;
      const visible = bottom <= top || (!below && box.bottom > top);
      setDirection(card !== undefined && visible ? "here" : below ? "down" : "up");
    };
    look();
    view.addEventListener("scroll", look, { passive: true });
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(look);
    resize?.observe(view);
    if (view.firstElementChild) resize?.observe(view.firstElementChild);
    return () => { view.removeEventListener("scroll", look); resize?.disconnect(); };
  }, [viewport, card, question?.seq]);
  if (card !== undefined && direction === "here") return null;
  const go = () => {
    const view = viewport.current;
    const target = card === undefined ? undefined : view?.querySelector<HTMLElement>('[data-kind="question"][data-state="pending"]');
    if (target) target.scrollIntoView({ block: "center" });
    else onGo();
    view?.focus({ preventScroll: true });
  };
  return (
    <div className="cl-conv-input">
      <button type="button" className="cl-conv-input__go" onClick={go}>
        <span className="cl-conv-input__dot" aria-hidden="true" />
        {S.needsInput}
        <MossIcon name={direction === "down" ? "chevron-down" : "chevron-up"} size={14} />
      </button>
      {card === undefined && <button type="button" className="cl-conv-input__dismiss" title={S.dismissInput} aria-label={S.dismissInput}
        onClick={() => { onDismiss(); viewport.current?.focus({ preventScroll: true }); }}><MossIcon name="close" size={14} /></button>}
    </div>
  );
}
