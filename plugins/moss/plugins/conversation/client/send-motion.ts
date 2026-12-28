import { Component, type RefObject } from "react";
import type { ConversationItem, UserItem } from "./types";

export type Motion = "Lift" | "Slide" | "Unfold";
// Change this word, then run scripts/pinned-bun scripts/code-send.ts to refresh both phones.
export const choice: Motion = "Slide";
const duration = { Lift: 280, Slide: 220, Unfold: 180 };
const easing = "cubic-bezier(.22,.72,.24,1)";

interface Props {
  viewport: RefObject<HTMLElement | null>;
  last?: UserItem;
  items: readonly ConversationItem[];
  following: () => boolean;
  pin: (el: HTMLElement) => void;
}

interface Before {
  scroll: number;
  field?: DOMRect;
}

// Only mounted in an open coding session. Watch the last *drawn* user message:
// one waiting above the composer joins the transcript when the agent takes it.
export class SendMotion extends Component<Props> {
  override getSnapshotBeforeUpdate(was: Props): Before | null {
    const { viewport, last, following } = this.props;
    const el = viewport.current;
    if (!el || !last || was.last?.id === last.id || !following() || !el.clientHeight || typeof el.animate !== "function") return null;
    // A page consisting entirely of tools can acquire its first user row by
    // loading older history. Likewise, taking a message back reveals an old row.
    if ((!was.last && was.items.length && was.items[0]?.id !== this.props.items[0]?.id) ||
        was.items.some(i => i.id === last.id)) return null;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    return { scroll: el.scrollTop, field: el.closest(".cl-agent-tab")?.querySelector(".cl-composer__field")?.getBoundingClientRect() };
  }

  override componentDidUpdate(_was: Props, _state: unknown, before: Before | null): void {
    const { viewport, last, pin, following } = this.props;
    const el = viewport.current;
    if (!el || !before || !following()) return;
    const column = el.querySelector<HTMLElement>(".cl-conv__column");
    const sent = column && [...column.querySelectorAll<HTMLElement>(':scope > [data-unit="user"]')].at(-1);
    if (!column || !sent || sent.dataset.key !== last?.id || el.querySelector(".cl-conv__stack")) return;
    pin(el);
    playSend(choice, column, sent, before, el.scrollTop, el.clientHeight);
  }

  override render(): null { return null; }
}

// Lay out and pin once. Only paint moves, so even a missed last frame leaves the
// right scroll position. Add displacements when another send is already moving.
export function playSend(motion: Motion, column: HTMLElement, sent: HTMLElement, before: Before, scroll: number, height: number): void {
  const timing = { id: "code-send", duration: duration[motion], easing };
  const push = (el: HTMLElement, x: number, y: number) =>
    el.animate([{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }], { ...timing, composite: "add" });
  const bubble = sent.querySelector<HTMLElement>(".cl-conv-user__bubble");
  if (motion === "Unfold") {
    if (bubble) {
      // An inset shadow paints inside the existing corners, behind the words.
      // The final fill is the ordinary background, with no extra layer to remove.
      const width = bubble.getBoundingClientRect().width;
      const color = getComputedStyle(bubble).backgroundColor;
      bubble.animate([
        { backgroundColor: "transparent", boxShadow: `inset -${width * .08}px 0 transparent` },
        { backgroundColor: "transparent", boxShadow: `inset -${width}px 0 ${color}` },
      ], timing);
    } else sent.animate([{ opacity: 0 }, { opacity: 1 }], timing);
    return;
  }
  const distance = Math.min(height, Math.max(0, scroll - before.scroll));
  const box = (bubble ?? sent).getBoundingClientRect();
  const floor = column.getBoundingClientRect().bottom;
  // A translated last row must never add scroll range, even for a tall picture.
  column.animate([{ overflowY: "clip" }, { overflowY: "clip" }], timing);
  if (distance) {
    for (let row = column.lastElementChild as HTMLElement | null; row; row = row.previousElementSibling as HTMLElement | null) {
      if (row.getBoundingClientRect().bottom < floor - height - distance) break;
      if (row === sent || row.dataset.unit === "approval" || row.querySelector("iframe[data-moss-sealed]")) continue;
      push(row, 0, distance);
    }
  }
  if (motion === "Lift") {
    const field = before.field;
    push(sent, field ? field.left - box.left : 0, Math.min(height, (field?.top ?? floor) - box.top));
    if (bubble) bubble.animate([{ backgroundColor: "transparent" }, { backgroundColor: "transparent", offset: .4 }, { backgroundColor: getComputedStyle(bubble).backgroundColor }], timing);
  } else {
    // When the page is short there is no scroll displacement to undo.
    push(sent, 0, distance || Math.min(48, box.height));
  }
}
