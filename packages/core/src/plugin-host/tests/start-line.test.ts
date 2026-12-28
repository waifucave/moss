// The line plugins start in by themselves: as many at once as there is room for, what matters first, and nothing that never starts.
import { describe, expect, test } from "bun:test";
import { HOLD_MS, LIVE_EVERY_MS, roomOf, START_RANK, StartLine, WATCH_MS } from "../start-line";

/** A computer by a clock of its own; `busy`: how full its processors are. */
function world(processors: number, busy: () => number = () => 0.2, openedLast?: (id: string) => number | undefined) {
  let t = 0, used = 0;
  const timers = new Set<{ at: number; fn: () => void }>();
  const line = new StartLine({ ...(openedLast === undefined ? {} : { openedLast }), processors, now: () => t, times: () => ({ busy: used, whole: t }), after: (ms, fn) => { const x = { at: t + ms, fn }; timers.add(x); return () => void timers.delete(x); } });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  const begun: string[] = [], ends = new Map<string, () => void>();
  return {
    line, begun,
    start: (id: string, rank: keyof typeof START_RANK = "moss", plugin = id) => line.run(id, START_RANK[rank], () => { begun.push(id); return new Promise<string>((r) => ends.set(id, () => r(id))); }, plugin),
    end: async (id: string) => { ends.get(id)!(); await settle(); },
    pass: async (ms: number) => {
      const to = t + ms;
      for (;;) {
        const next = [...timers].filter((x) => x.at <= to).sort((a, b) => a.at - b.at)[0];
        const at = next?.at ?? to;
        used += busy() * (at - t); t = at;
        if (next === undefined) break;
        timers.delete(next); next.fn(); await settle();
      }
      await settle();
    },
    settle,
  };
}

describe("the line plugins start in", () => {
  test("half the processors at most, one on a small computer, four on a big one", () => {
    expect([1, 2, 3, 4, 8, 10, 32].map(roomOf)).toEqual([1, 1, 1, 2, 4, 4, 4]);
  });

  test("the first goes at once; another beside it only once the processors were seen to have time to spare; the next when one ends", async () => {
    const w = world(4);
    for (const id of ["a", "b", "c"]) void w.start(id);
    await w.settle();
    expect(w.begun).toEqual(["a"]);
    await w.pass(WATCH_MS);
    expect(w.begun).toEqual(["a", "b"]);
    await w.pass(HOLD_MS / 2);
    expect([w.begun, w.line.waiting()]).toEqual([["a", "b"], ["c"]]);
    await w.end("a");
    expect(w.begun).toEqual(["a", "b", "c"]);
  });

  test("on a computer others keep busy they go one after the other, and all of them go", async () => {
    const w = world(8, () => 0.97);
    const all = ["a", "b", "c", "d"].map((id) => w.start(id));
    for (const id of ["a", "b", "c", "d"]) {
      await w.pass(2_000);
      expect(w.begun.at(-1)).toBe(id);
      await w.end(id);
    }
    expect(await Promise.all(all)).toEqual(["a", "b", "c", "d"]);
  });

  test("what matters first goes first, whenever it came; those alike keep their order", async () => {
    const w = world(2);
    for (const [id, rank] of [["first", "own"], ["adapter", "adapter"], ["editor", "own"], ["moss-1", "moss"], ["service", "service"], ["moss-2", "moss"], ["new", "added"]] as const) void w.start(id, rank);
    expect(w.line.waiting()).toEqual(["service", "new", "moss-1", "moss-2", "editor", "adapter"]);
  });

  test("what the window shows comes first: the open panels, then the list the person opened, also what joins the line later; no more at once for it", async () => {
    const w = world(2);
    for (const [id, rank] of [["first", "own"], ["service", "service"], ["figure", "moss"], ["office", "own"], ["media", "own"]] as const) void w.start(id, rank);
    w.line.expect({ open: ["media"], listed: ["office", "mochi", "media"] });
    void w.start("mochi", "own");
    expect(w.line.waiting()).toEqual(["media", "office", "mochi", "service", "figure"]);
    await w.pass(WATCH_MS * 2);
    expect(w.begun).toEqual(["first"]);
    await w.end("first");
    expect(w.begun).toEqual(["first", "media"]);
    // The list is closed again, the panel still open.
    w.line.expect({ listed: [] });
    expect(w.line.waiting()).toEqual(["service", "figure", "office", "mochi"]);
  });

  test("the few opened last go right after the services and what was just added; among the rest of one rank, the ones opened later first", () => {
    const place: Record<string, number> = { mochi: 0, office: 1, media: 2, scene: 3, creative: 4, azure: 0 };
    const w = world(2, undefined, (id) => place[id]);
    for (const [id, rank] of [["first", "own"], ["alpha", "own"], ["creative", "own"], ["scene", "own"], ["media", "own"], ["office", "own"], ["figure", "moss"], ["azure", "adapter"], ["service", "service"], ["mochi", "own"]] as const) void w.start(id, rank);
    expect(w.line.waiting()).toEqual(["service", "mochi", "office", "media", "figure", "scene", "creative", "alpha", "azure"]);
  });

  test("while something a person opened starts, nothing else in line begins; then the line goes on, also when that start takes long or fails", async () => {
    const w = world(8);
    let up = (): void => {};
    const opened = w.line.first(() => new Promise<string>((r) => { up = () => r("shown"); }));
    void w.start("a");
    await w.pass(HOLD_MS / 2);
    expect(w.begun).toEqual([]);
    up();
    expect(await opened).toBe("shown");
    await w.settle();
    expect(w.begun).toEqual(["a"]);
    await w.end("a");

    void w.line.first(() => new Promise(() => {}));
    void w.start("b");
    await w.pass(HOLD_MS);
    expect(w.begun).toEqual(["a", "b"]);
    await w.end("b");

    const failed = w.line.first(() => Promise.reject(new Error("no")));
    void w.start("c");
    expect(await failed.catch((e: Error) => e.message)).toBe("no");
    await w.settle();
    expect(w.begun).toEqual(["a", "b", "c"]);
  });

  test("while a live screen is watched the next begins once the processors had time to spare, one at a time; the rest go on when the watching ends", async () => {
    let busy = 0.97;
    const w = world(8, () => busy);
    w.line.live(true);
    for (const id of ["a", "b", "c"]) void w.start(id);
    await w.pass(WATCH_MS * 4);
    expect(w.begun).toEqual([]);
    busy = 0.3;
    await w.pass(WATCH_MS * 2);
    expect(w.begun).toEqual(["a"]);
    // With room for four, still none beside it.
    await w.pass(WATCH_MS * 4);
    expect(w.begun).toEqual(["a"]);
    busy = 0.97;
    await w.pass(WATCH_MS * 2);
    await w.end("a");
    await w.pass(WATCH_MS * 2);
    expect(w.begun).toEqual(["a"]);
    w.line.live(false);
    await w.settle();
    expect(w.begun).toEqual(["a", "b"]);
  });

  test("on a computer that stays busy while a screen is watched each still goes, one in a while, and one somebody asks for goes at once", async () => {
    const w = world(8, () => 0.97);
    w.line.live(true);
    for (const id of ["a", "b", "c", "d"]) void w.start(id);
    await w.pass(LIVE_EVERY_MS - 1);
    expect(w.begun).toEqual([]);
    await w.pass(WATCH_MS + 1);
    expect(w.begun).toEqual(["a"]);
    await w.end("a");
    w.line.ask((id) => id === "d");
    await w.settle();
    expect(w.begun).toEqual(["a", "d"]);
    await w.end("d");
    await w.pass(LIVE_EVERY_MS + WATCH_MS);
    expect(w.begun).toEqual(["a", "d", "b"]);
  });

  test("one that is asked for starts at once, whatever runs; asked for without a name, all do", async () => {
    const w = world(1, () => 1);
    for (const id of ["a", "b", "c", "d"]) void w.start(id);
    w.line.ask((id) => id === "c");
    await w.settle();
    expect(w.begun).toEqual(["a", "c"]);
    w.line.ask();
    await w.settle();
    expect([w.begun, w.line.waiting()]).toEqual([["a", "c", "b", "d"], []]);
  });

  test("a request before the registry opens includes the listings that arrive while it opens", async () => {
    const w = world(1, () => 1);
    const ready = Promise.withResolvers<void>();
    void w.start("service");
    void w.start("mcp:already waiting");
    w.line.askUntil(id => id.startsWith("mcp:"), ready.promise);
    void w.start("adapter");
    void w.start("mcp:arrived later");
    await w.settle();
    expect(w.begun).toEqual(["service", "mcp:already waiting", "mcp:arrived later"]);
    ready.resolve();
    await w.settle();
    void w.start("mcp:after startup");
    await w.end("service");
    expect(w.line.waiting()).toEqual(["adapter", "mcp:after startup"]);
    await w.end("mcp:already waiting");
    await w.end("mcp:arrived later");
    expect(w.begun.at(-1)).toBe("adapter");
  });

  test("one that takes long, or fails, keeps nobody out", async () => {
    const w = world(1, () => 1);
    void w.start("slow");
    void w.start("next");
    await w.settle();
    await w.pass(HOLD_MS - 1);
    expect(w.begun).toEqual(["slow"]);
    await w.pass(1);
    expect(w.begun).toEqual(["slow", "next"]);
    const failed = w.line.run("fails", START_RANK.moss, () => Promise.reject(new Error("no")));
    void w.start("last");
    await w.end("next");
    await expect(failed).rejects.toThrow("no");
    await w.settle();
    expect(w.begun.at(-1)).toBe("last");
    // The slow one ends after all: its place was given away already, and is given only once.
    await w.end("slow");
    void w.start("after");
    await w.settle();
    expect(w.begun.at(-1)).toBe("last");
  });
});
