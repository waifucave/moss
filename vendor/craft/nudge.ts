// The pointer input that keeps a Craft editor drawing. Some editors draw only on input and answer a question of MOSS's on a frame,
// so while one waits their canvas is told, again and again, that the pointer moved. It is told where the pointer really is: a person
// may be holding it down on the page, and a move to anywhere else would drag what they draw or carry there.

/** Where the pointer is taken to be while the person's own isn't over the editor. */
const AWAY = 120;

export class PointerNudge {
  #waiting = 0;
  #timer?: ReturnType<typeof setInterval>;
  #sending = false;
  /** The person pressed on the canvas and hasn't let go: the pointer is the editor's wherever it goes. */
  #held = false;
  #at?: { x: number; y: number; buttons: number; type: string; id: number };

  constructor(doc: Pick<Document, "addEventListener">, private readonly canvas: () => EventTarget, private readonly ms: number) {
    const seen = (e: PointerEvent) => {
      if (this.#sending) return;
      const over = e.target === this.canvas();
      if (e.type === "pointerdown" && over) this.#held = true;
      if ((e.type === "pointerup" || e.type === "pointercancel") && e.buttons === 0) this.#held = false;
      // Left the window altogether: no move tells of it.
      const left = e.type === "pointerout" && e.relatedTarget === null;
      this.#at = this.#held || (over && !left) ? { x: e.clientX, y: e.clientY, buttons: e.buttons, type: e.pointerType, id: e.pointerId } : undefined;
    };
    for (const type of ["pointermove", "pointerdown", "pointerup", "pointercancel", "pointerout"] as const) doc.addEventListener(type, seen, true);
  }

  /** Counted: input goes on until every `draw` has its `rest`. */
  draw(): void {
    if (this.#waiting++ > 0) return;
    let i = 0;
    this.#timer = setInterval(() => {
      i++;
      const c = this.canvas();
      const at = this.#at;
      const where = { bubbles: true, clientX: at?.x ?? AWAY + (i % 9), clientY: at?.y ?? AWAY + (i % 7), buttons: at?.buttons ?? 0 };
      this.#sending = true;
      try {
        c.dispatchEvent(new PointerEvent("pointermove", { ...where, pointerType: at?.type || "mouse", pointerId: at?.id ?? 0 }));
        c.dispatchEvent(new MouseEvent("mousemove", where));
      } finally {
        this.#sending = false;
      }
    }, this.ms);
  }

  rest(): void {
    if (--this.#waiting > 0 || this.#timer === undefined) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
