import { Component, type RefObject } from "react";
import type { ConversationItem } from "./types";

interface Props {
  viewport: RefObject<HTMLElement | null>;
  last?: string;
  items: readonly ConversationItem[];
  following: () => boolean;
  pin: (el: HTMLElement) => void;
}

// Watch the last drawn user row. A queued message enters the log when taken.
// From further up, the send itself jumps to the end without sliding through history.
export class SendMotion extends Component<Props> {
  override getSnapshotBeforeUpdate(was: Props): number | null {
    const { viewport, last, items, following } = this.props;
    const el = viewport.current;
    if (!el || !last || was.last === last || !following() || !el.clientHeight || typeof el.animate !== "function") return null;
    // Loading an earlier page or taking a message back can reveal an old row.
    if ((!was.last && was.items.length && was.items[0]?.id !== items[0]?.id) || was.items.some(i => i.id === last)) return null;
    return matchMedia("(prefers-reduced-motion: reduce)").matches ? null : el.scrollTop;
  }

  override componentDidUpdate(_was: Props, _state: unknown, before: number | null): void {
    const { viewport, last, pin, following } = this.props;
    const el = viewport.current;
    if (!el || before === null || !following() || el.querySelector(".cl-conv__stack")) return;
    const column = el.querySelector<HTMLElement>(".cl-conv__column");
    const sent = column && [...column.querySelectorAll<HTMLElement>(':scope > [data-unit="user"]')].at(-1);
    if (!column || !sent || sent.dataset.key !== last) return;
    pin(el);
    slide(column, sent, el.scrollTop - before, el.clientHeight);
  }

  override render(): null { return null; }
}

// The scroll position is already final. Add displacements in paint alone so a
// second send can start while the first is moving, even if a frame is missed.
export function slide(column: HTMLElement, sent: HTMLElement, by: number, height: number): void {
  const timing = { id: "code-send", duration: 220, easing: "cubic-bezier(.22,.72,.24,1)" };
  const push = (el: Element, y: number) =>
    el.animate([{ translate: `0px ${y}px` }, { translate: "0px 0px" }], { ...timing, composite: "add" });
  const distance = Math.min(height, Math.max(0, by));
  // A translated last row must never add scroll range, even for a tall picture.
  column.animate([{ overflowY: "clip" }, { overflowY: "clip" }], timing);
  if (distance) {
    const above = column.getBoundingClientRect().bottom - height - distance;
    // (What stands at the end has a box round it only now and then: without one its own rows are pushed.)
    for (const row of [...column.children].flatMap((r) => (r.matches(".cl-conv-end") && r.getClientRects().length === 0 ? [...r.children] : [r])).reverse()) {
      if (row.getBoundingClientRect().bottom < above) break;
      if (row === sent || row.matches('[data-unit="approval"]') || row.querySelector("iframe[data-moss-sealed]")) continue;
      push(row, distance);
    }
  }
  // A short page has no scroll displacement to undo.
  push(sent, distance || Math.min(48, (sent.querySelector(".cl-conv-user__bubble") ?? sent).getBoundingClientRect().height));
}
