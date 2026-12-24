// A card someone is at stays where it is: while the pointer is over an open question or permission card, a finger is on it, or something in it
// has the keyboard, what comes in around it doesn't move it from under them. Both windows' conversations use it (MOSS and MOSS Code).
//
// The card's place in the window is measured, and put right after each change of what is drawn; whoever scrolls says so (`scrolled`), and the
// place they left it at counts from then on. Once they are gone, or the card is answered, the conversation is told (`letGo`) and goes on as before.
import { useEffect, useRef, type RefObject } from "react";

/** Gone only after this long: a finger's press is made as it lifts, and a pointer may cross the gap between two cards. */
export const LEFT_MS = 250;

export class CardHold {
  /** The card under the pointer or finger, and the one held with where it stands. */
  #under: HTMLElement | undefined;
  #held: HTMLElement | undefined;
  #top = 0;
  #leaving: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly view: () => HTMLElement | null, private readonly cards: string, private readonly letGo: () => void) {}

  #cardOf(t: unknown): HTMLElement | undefined {
    const card = t instanceof Element ? t.closest<HTMLElement>(this.cards) : null;
    return card !== null && this.view()?.contains(card) === true ? card : undefined;
  }

  /** The card someone is at now: one that was answered or went away is none. */
  #now(): HTMLElement | undefined {
    if (this.#under !== undefined && this.#cardOf(this.#under) !== this.#under) this.#under = undefined;
    return this.#under ?? this.#cardOf(document.activeElement);
  }

  #take(card: HTMLElement | undefined): void {
    if (card === this.#held) return;
    this.#held = card;
    if (card === undefined) return;
    this.#top = card.getBoundingClientRect().top;
    this.#stopSlides(card);
  }

  /** A card reached while it slides to its place (MOSS's bubbles make room softly) stops where it is drawn: what slides stands at its place at
   *  once, and the view goes the rest of the way back. */
  #stopSlides(card: HTMLElement): void {
    const el = this.view();
    if (el === null || typeof el.getAnimations !== "function") return;
    for (const a of el.getAnimations({ subtree: true })) {
      const slides = a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some((k) => k["translate"] !== undefined && k["translate"] !== "none");
      if (slides && a.effect!.getComputedTiming().endTime !== Infinity) a.finish();
    }
    const by = card.getBoundingClientRect().top - this.#top;
    if (by !== 0) { el.scrollTop += by; this.#top = card.getBoundingClientRect().top; }
  }

  #look = (): void => {
    const was = this.#held;
    this.#take(this.#now());
    if (was !== undefined && this.#held === undefined) this.letGo();
  };

  #stay(): void { clearTimeout(this.#leaving); this.#leaving = undefined; }

  #left = (): void => {
    this.#leaving ??= setTimeout(() => { this.#leaving = undefined; this.#under = undefined; this.#look(); }, LEFT_MS);
  };

  #over = (e: Event): void => {
    const card = this.#cardOf(e.target);
    if (card === undefined) { if (this.#under !== undefined) this.#left(); return; }
    this.#stay();
    this.#under = card;
    this.#look();
  };

  /** What has the keyboard changed: where it goes is known a moment later. */
  #focus = (): void => { setTimeout(this.#look, 0); };

  holds(): boolean { return this.#held !== undefined && this.#now() === this.#held; }

  /** After what is drawn changed: puts the held card back where it stood. False when none is held, and the end may be followed. */
  keep(): boolean {
    this.#take(this.#now());
    const card = this.#held, el = this.view();
    if (card === undefined || el === null) return false;
    const by = card.getBoundingClientRect().top - this.#top;
    if (by !== 0) { el.scrollTop += by; this.#top = card.getBoundingClientRect().top; }
    return true;
  }

  /** The view was scrolled: the card stays where that left it. */
  scrolled(): void { if (this.#held !== undefined) this.#top = this.#held.getBoundingClientRect().top; }

  /** Whether what stands at `top` and below lies over the held card. */
  coveredFrom(top: number): boolean { return this.holds() && this.#held!.getBoundingClientRect().bottom > top; }

  /** They did something that takes them elsewhere (sent a message, say). A pointer that moves on the card holds it anew. */
  drop(): void { this.#stay(); this.#under = this.#held = undefined; }

  /** Listens on the view; gives back the undo. */
  listen(el: HTMLElement): () => void {
    el.addEventListener("pointerover", this.#over);
    el.addEventListener("pointerdown", this.#over);
    el.addEventListener("pointerleave", this.#left);
    el.addEventListener("pointercancel", this.#left);
    document.addEventListener("focusin", this.#focus);
    document.addEventListener("focusout", this.#focus);
    // A sealed card is a frame: the keyboard going in and out of it is told to the window alone.
    window.addEventListener("focus", this.#focus);
    window.addEventListener("blur", this.#focus);
    return () => {
      this.#stay();
      el.removeEventListener("pointerover", this.#over);
      el.removeEventListener("pointerdown", this.#over);
      el.removeEventListener("pointerleave", this.#left);
      el.removeEventListener("pointercancel", this.#left);
      document.removeEventListener("focusin", this.#focus);
      document.removeEventListener("focusout", this.#focus);
      window.removeEventListener("focus", this.#focus);
      window.removeEventListener("blur", this.#focus);
    };
  }
}

/** The hold of one conversation view over the cards `cards` picks in it. `letGo`: they left the card, with no change drawn. */
export function useCardHold(view: RefObject<HTMLElement | null>, cards: string, letGo: () => void): CardHold {
  const go = useRef(letGo);
  go.current = letGo;
  const hold = useRef<CardHold | undefined>(undefined);
  hold.current ??= new CardHold(() => view.current, cards, () => go.current());
  useEffect(() => (view.current === null ? undefined : hold.current!.listen(view.current)), []); // eslint-disable-line react-hooks/exhaustive-deps
  return hold.current;
}
