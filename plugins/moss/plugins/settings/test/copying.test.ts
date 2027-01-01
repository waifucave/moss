import { expect, test } from "bun:test";
import { watchCopying } from "../client/copying";

test("what is still being copied is read again after a read that got no answer", async () => {
  const real = globalThis.setTimeout, waits: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void) => { waits.push(fn); return 0; }) as unknown as typeof setTimeout;
  let calls = 0;
  const seen: unknown[] = [];
  try {
    const stop = watchCopying(async () => { if (++calls === 1) throw new Error("no answer"); return { on: "Studio", files: 3, waiting: [] }; }, (s) => seen.push(s));
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect([seen.length, waits.length]).toEqual([0, 1]);
    waits.shift()!();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(seen).toEqual([{ on: "Studio", files: 3, waiting: [] }]);
    stop();
  } finally { globalThis.setTimeout = real; }
});
