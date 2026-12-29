// What a watched tab looks like (`browser/tab-pictures.ts`): the agent's own pictures and the frames there are anyway, one asked for where there is none, a new
// one after the page changed, and never more than one a second made small.
import { describe, expect, test } from "bun:test";
import type { TabView } from "../../src/browser";
import { TabPictures, type SeenFrame } from "../../src/browser/tab-pictures";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const tab = (over: Partial<TabView> = {}) => ({ id: "t", url: "https://a.example/", loading: false, heldByUser: false, ...over }) as TabView;

function setup(o: { asked?: () => Promise<string> } = {}) {
  const s = { now: 10_000, asks: 0, made: 0, latest: undefined as SeenFrame | undefined };
  const pictures = new TabPictures({
    ask: () => { s.asks++; return o.asked?.() ?? Promise.resolve(b64(`asked ${s.asks}`)); },
    latest: () => s.latest, now: () => s.now, askWaitMs: 20,
    shrink: async (bytes) => { s.made++; return { width: 10, height: 5, data: Buffer.from(bytes).toString() }; },
  });
  const look = async (after?: number, view = tab()) => { const p = await pictures.newest(view, after); return p === undefined ? undefined : `${p.number} ${p.data}`; };
  return { s, pictures, look };
}

describe("a watched tab's pictures", () => {
  test("one is asked for where there is none, once; then the agent's come, each once", async () => {
    const { s, pictures, look } = setup();
    expect(await look()).toBe("1 asked 1");
    s.now += 5_000;
    expect([await look(1), s.asks]).toEqual([undefined, 1]);
    pictures.took(tab(), b64("agent"));
    expect(await look(1)).toBe("2 agent");
    expect([await look(2), await look(), s.asks, s.made]).toEqual([undefined, "2 agent", 1, 2]);
  });

  test("a frame that is there anyway is shown, the newest of the two, and nothing is asked", async () => {
    const { s, pictures, look } = setup();
    s.latest = { data: b64("frame"), at: 9_000 };
    expect(await look()).toBe("1 frame");
    s.now += 2_000;
    pictures.took(tab(), b64("agent"));
    expect(await look(1)).toBe("2 agent");
    s.now += 2_000;
    s.latest = { data: b64("later frame"), at: s.now };
    expect([await look(2), s.asks]).toEqual(["3 later frame", 0]);
  });

  test("however often it is looked at, one a second is made at most", async () => {
    const { s, pictures, look } = setup();
    await look();
    for (let i = 0; i < 5; i++) { s.now += 100; pictures.took(tab(), b64(`p${i}`)); expect(await look(1)).toBeUndefined(); }
    s.now += 600;
    expect([await look(1), s.made]).toEqual(["2 p4", 2]);
  });

  test("a page loaded anew, another address and a tab the person gave back are asked for again, once each", async () => {
    const { s, pictures, look } = setup();
    await look();
    const says = (over: Partial<TabView>) => pictures.event({ type: "tab_changed", tab: tab(over) });
    for (const [n, steps] of [[2, [{ loading: true }, { loading: false }]], [3, [{ url: "https://b.example/" }]], [4, [{ url: "https://b.example/", heldByUser: true }, { url: "https://b.example/" }]]] as const) {
      s.now += 2_000;
      for (const step of steps) says(step);
      expect([await look(n - 1), await look(n), s.asks]).toEqual([`${n} asked ${n}`, undefined, n]);
    }
  });

  test("the agent's picture of a page it has left since isn't shown as the page it is on", async () => {
    const { s, pictures, look } = setup();
    pictures.took(tab(), b64("the page before"));
    s.now += 1_000;
    pictures.event({ type: "tab_changed", tab: tab({ url: "https://b.example/" }) });
    expect(await look(undefined, tab({ url: "https://b.example/" }))).toBe("1 asked 1");
  });

  test("one that couldn't be taken is asked for again a few seconds later; two devices that look at once share one", async () => {
    let fails = true;
    const { s, look } = setup({ asked: async () => { if (fails) throw new Error("the tab stopped drawing"); return b64("ok"); } });
    expect([await look(), await look(), s.asks]).toEqual([undefined, undefined, 1]);
    fails = false;
    s.now += 5_000;
    expect([await Promise.all([look(), look()]), s.asks, s.made]).toEqual([["1 ok", "1 ok"], 2, 1]);
  });

  test("a tab that takes long to be pictured keeps nobody waiting; its picture is there at a later look", async () => {
    const slow = Promise.withResolvers<string>();
    const { s, look } = setup({ asked: () => slow.promise });
    expect([await look(), await look(), s.asks]).toEqual([undefined, undefined, 1]);
    slow.resolve(b64("late"));
    await Bun.sleep(0);
    expect([await look(), s.asks]).toEqual(["1 late", 1]);
  });

  test("a closed tab leaves nothing behind", async () => {
    const { pictures, look, s } = setup();
    pictures.took(tab(), b64("agent"));
    pictures.event({ type: "tab_closed", id: "t", computer: "Studio" });
    expect([await look(), s.asks]).toEqual(["1 asked 1", 1]);
  });
});
