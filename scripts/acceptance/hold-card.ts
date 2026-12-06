// A step that works on a card the island shows HOLDS it the way a person does: the pointer over the card, which the island's queue takes as attention and never folds (queue.ts `currentHeld`). An
// untouched card folds into the strip 12 s after it is shown (`readSeconds`), and a step that reads or presses it a slow while later reads a card the island has put away. The hold is kept until the
// step's press or last read and then let go. Steps that test the fold itself do not hold (they say so). Holds are counted per card: nested steps share one pointer, let go when the last stops.

/** What a hold needs of the DevTools connection (the harness's `Cdp` has it). */
export interface HoldCdp {
  readonly frames: ReadonlyMap<string, { session: string; type: string; url: string }>;
  evaluate(session: string, expression: string): Promise<unknown>;
  send(method: string, params: Record<string, unknown>, session?: string): Promise<unknown>;
}

const held = new Map<string, { count: number; at?: { session: string; x: number; y: number }; cdp: HoldCdp }>();

/** The card's place in a document where the island draws it (shown, not the conversation's own copy): its centre in that document's viewport, else undefined. */
const WHERE = (cardId: string): string => `(() => {
  const el = document.querySelector(${JSON.stringify(`[data-moss-card="${cardId}"]`)});
  if (!el || el.closest('.cl-conv-approval')) return '';
  for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).visibility === 'hidden') return '';
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 ? JSON.stringify({ x: r.x + r.width / 2, y: r.y + Math.min(8, r.height / 2) }) : '';
})()`;

async function tryHover(cdp: HoldCdp, cardId: string): Promise<{ session: string; x: number; y: number } | undefined> {
  for (const f of [...cdp.frames.values()]) {
    if (f.type !== "page" && f.type !== "iframe") continue;
    const said = await Promise.race([cdp.evaluate(f.session, WHERE(cardId)).catch(() => ""), new Promise<string>((r) => setTimeout(() => r(""), 2_000))]);
    if (typeof said !== "string" || said === "") continue;
    const at = JSON.parse(said) as { x: number; y: number };
    // Two moves: the first enters the card, the second is the pointer resting on it (a touch, which also starts the card's wait again).
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y, button: "none", buttons: 0 }, f.session).catch(() => undefined);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x + 1, y: at.y, button: "none", buttons: 0 }, f.session).catch(() => undefined);
    return { session: f.session, ...at };
  }
  return undefined;
}

export interface Hold {
  /** "holding at x,y", "not yet found" or "let go": for a failure line. */
  state(): string;
  /** Lets go (the last holder of the card moves the pointer off it). */
  stop(): Promise<void>;
}

/** Starts holding the card: looks for it where the island draws it, every 700 ms until it is found and again while held (a card that moves to the window and back is found again), until `stop`. */
export function holdCard(cdp: HoldCdp, cardId: string, every = 700): Hold {
  const entry = held.get(cardId) ?? { count: 0, cdp };
  entry.count++;
  held.set(cardId, entry);
  let stopped = false;
  const owner = entry.count === 1;
  if (owner) {
    void (async () => {
      while (!stopped && held.get(cardId) === entry) {
        const at = await tryHover(cdp, cardId).catch(() => undefined);
        if (at !== undefined) entry.at = at;
        await new Promise((r) => setTimeout(r, every));
      }
    })();
  }
  return {
    state: () => (stopped ? "let go" : entry.at === undefined ? "not yet found" : `holding at ${Math.round(entry.at.x)},${Math.round(entry.at.y)}`),
    async stop() {
      if (stopped) return;
      stopped = true;
      if (--entry.count > 0) return;
      held.delete(cardId);
      if (entry.at !== undefined) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, button: "none", buttons: 0 }, entry.at.session).catch(() => undefined);
    },
  };
}
