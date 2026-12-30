// The bots' pictures in the views main sends its windows: each once, and again when it changes.
import { describe, expect, test } from "bun:test";
import { followView, PicturesSent } from "../src/shared/view-pictures";
import type { MossView } from "../src/shared/view";

const A = "data:image/webp;base64,AAAA", B = "data:image/webp;base64,BBBB";
const view = (pictures: Record<string, string | undefined>, rev = 0) => ({ settingsRev: rev, bots: Object.entries(pictures).map(([id, portrait]) => ({ id, name: id, ...(portrait !== undefined ? { portrait } : {}) })) }) as unknown as MossView;
const settle = () => new Promise((r) => setTimeout(r, 2));
const of = (v: MossView | undefined) => Object.fromEntries((v?.bots ?? []).map((b) => [b.id, b.portrait]));

/** Main and one page of it; `load` is the page loaded (again). */
function rig(start: MossView) {
  let now = start, hear: ((v: MossView) => void) | undefined;
  const sent = new PicturesSent(), wire: MossView[] = [], shown: MossView[] = [];
  return {
    wire, shown,
    async load() { followView({ view: async () => now, onView: (fn) => { hear = fn; return () => {}; } }, (v) => shown.push(v)); await settle(); },
    async change(v: MossView) { now = v; const w = sent.slim(v); wire.push(w); hear?.(w); await settle(); },
  };
}

describe("a view's pictures", () => {
  test("go once, and again when one changes; the page shows them all each time", async () => {
    const r = rig(view({ juniper: A, kite: B, luna: undefined }));
    await r.load();
    for (const [v, carried] of [[view({ juniper: A, kite: B, luna: undefined }, 1), [A, B, undefined]], [view({ juniper: A, kite: B, luna: undefined }, 2), [undefined, undefined, undefined]], [view({ juniper: B, kite: B, luna: A }, 3), [B, undefined, A]], [view({ juniper: undefined, kite: B, luna: A }, 4), [undefined, undefined, undefined]]] as const) {
      await r.change(v);
      expect(r.wire.at(-1)!.bots.map((b) => b.portrait)).toEqual([...carried]);
      expect(r.shown.at(-1)).toEqual(v);
    }
    // Taken away and given back: sent again.
    await r.change(view({ juniper: B, kite: B, luna: A }, 5));
    expect([r.wire.at(-1)!.bots[0]!.portrait, of(r.shown.at(-1))]).toEqual([B, { juniper: B, kite: B, luna: A }]);
  });
  test("a page loaded again has them from its first view, whatever was sent to the one before", async () => {
    const r = rig(view({ juniper: A }));
    await r.load();
    await r.change(view({ juniper: A }, 1));
    // A change that reaches the new page before its first view does.
    void r.load();
    await r.change(view({ juniper: A }, 2));
    expect([r.wire.at(-1)!.bots[0]!.portrait, of(r.shown.at(-1)), r.shown.at(-1)!.settingsRev]).toEqual([undefined, { juniper: A }, 2]);
  });
});
