// A computer's tabs in the web companion: the list kept current by the `browser` area's events, one's stream over
// `browser.stream`, and a tab as the person sees it (pictures until they take it over), against a fake link that answers as
// the protocol's shapes say.

import { describe, expect, test } from "bun:test";

import { LinkError, type LinkStream } from "../protocol/rtc-link";
import type { TabPicture, TabStreamDecoders } from "../src/tab-stream";
import { keyInput, TabViewer, type ViewerLink } from "../src/tab-viewer";
import { type BrowserTab, ownerLabel, readTab, TabList, TabStreamInbox, tabTitle, TabWatch, type WatchState } from "../src/tabs";

const tabView = (id: string, over: Record<string, unknown> = {}) => ({
  id, computer: "Studio", owner: { kind: "bot", bot: "alpha" }, partition: "persist:bot-alpha", url: `https://example.com/${id}`,
  title: `Page ${id}`, place: "headless", viewport: { width: 1280, height: 800 }, loading: false, heldByUser: false, ...over,
});

function frame(kind: 1 | 2 | 3, payload: Uint8Array, key = false): Uint8Array {
  const out = new Uint8Array(16 + payload.byteLength);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1);
  v.setUint8(1, kind);
  v.setUint8(2, key ? 1 : 0);
  v.setUint32(12, payload.byteLength);
  out.set(payload, 16);
  return out;
}
const json = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
const config = (codec = "jpeg") => frame(1, json({ codec, width: 1280, height: 800, codecString: codec }));
/** A JPEG's start with its frame header (640x400), and `n` last for the fake decoder to report. */
const jpegOf = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 1, 144, 2, 128, 1, 1, 0x11, 0, n]);
const picture = (n: number) => frame(2, jpegOf(n), true);
/** A picture stamped `ts` microseconds. */
const stamped = (n: number, ts: number, key = true) => {
  const f = frame(2, jpegOf(n), key);
  new DataView(f.buffer).setBigInt64(4, BigInt(ts));
  return f;
};
/** What an ack for `ts` must be: version 1, kind 4, flags 0, the timestamp, length 0. */
const ackBytes = (ts: number) => {
  const a = new Uint8Array(16);
  const v = new DataView(a.buffer);
  v.setUint8(0, 1);
  v.setUint8(1, 4);
  v.setBigInt64(4, BigInt(ts));
  return a;
};
const ended = (reason: string) => frame(3, json({ reason }));

/** A link that answers by method, and lets the test send notifications and open streams. */
function fakeLink(answers: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const notes = new Map<string, Set<(p: unknown) => void>>();
  let streamHandler: ((s: LinkStream, meta: unknown) => void) | undefined;
  const link = {
    request: async <R>(method: string, params: unknown): Promise<R> => {
      const p = params as Record<string, unknown>;
      calls.push([method, p]);
      const answer = answers[method];
      if (!answer) throw new Error(`${method} isn't allowed`);
      return (await answer(p)) as R;
    },
    onNotify: (method: string, fn: (p: unknown) => void) => {
      const set = notes.get(method) ?? new Set();
      notes.set(method, set);
      set.add(fn);
      return () => set.delete(fn);
    },
    onStream: (label: string, fn: (s: LinkStream, meta: unknown) => void) => {
      expect(label).toBe("browser.stream");
      streamHandler = fn;
      return () => (streamHandler = undefined);
    },
  };
  const open = (meta: unknown) => {
    let data: ((b: Uint8Array) => void) | undefined;
    let end: ((e?: Error) => void) | undefined;
    const aborted: string[] = [];
    const written: Uint8Array[] = [];
    const stream = {
      id: "s", label: "browser.stream", priority: "screenshots", write: async (b: Uint8Array) => void written.push(b), end: () => {},
      abort: (r?: string) => aborted.push(r ?? ""),
      onData: (fn: (b: Uint8Array) => void) => ((data = fn), () => (data = undefined)),
      onEnd: (fn: (e?: Error) => void) => ((end = fn), () => (end = undefined)),
    } as unknown as LinkStream;
    streamHandler!(stream, meta);
    return { aborted, written, send: (b: Uint8Array) => data?.(b), finish: (e?: Error) => end?.(e) };
  };
  const notify = (method: string, p: unknown) => notes.get(method)?.forEach((fn) => fn(p));
  /** What the page opened itself, and the lines it wrote there. */
  const inputs: { meta: unknown; lines: unknown[]; ended: boolean; say(text: string): void }[] = [];
  const viewer: ViewerLink = {
    ...link,
    openStream: (label, priority, meta) => {
      expect([label, priority]).toEqual(["browser.input", "control"]);
      let data: ((b: Uint8Array) => void) | undefined;
      const i = { meta, lines: [] as unknown[], ended: false, say: (t: string) => data?.(new TextEncoder().encode(t)) };
      inputs.push(i);
      return {
        id: "i", label, priority, write: async (b: Uint8Array) => void i.lines.push(JSON.parse(new TextDecoder().decode(b))), end: () => void (i.ended = true), abort: () => {},
        onData: (fn: (b: Uint8Array) => void) => ((data = fn), () => {}), onEnd: () => () => {},
      } as LinkStream;
    },
  };
  return { link, viewer, inputs, calls, open, notify, listeners: () => notes.get("core.event")?.size ?? 0 };
}

const images = (): TabStreamDecoders => ({
  decodeImage: async (jpeg) => ({ image: {} as CanvasImageSource, width: 640, height: jpeg[jpeg.byteLength - 1]!, close: () => {} }),
});
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the tab list", () => {
  test("follows the browser area, lists the tabs (yours first, then by title), and stays current", async () => {
    const f = fakeLink({
      "events.subscribe": () => ({ ok: true }),
      "events.unsubscribe": () => ({ ok: true }),
      "browser.tabs": () => ({ tabs: [tabView("t2", { title: "Zebra" }), tabView("t1", { title: "Apple" }), tabView("t3", { owner: { kind: "user" }, title: "Mine" }), { id: "broken" }] }),
    });
    const seen: string[][] = [];
    const list = new TabList(f.link, (tabs) => seen.push(tabs.map((t) => t.id)));
    await list.open();
    expect(f.calls.slice(0, 2)).toEqual([["events.subscribe", { areas: ["browser"] }], ["browser.tabs", {}]]);
    expect(seen.at(-1)).toEqual(["t3", "t1", "t2"]);

    f.notify("core.event", { type: "tab_changed", tab: tabView("t1", { title: "Banana", url: "https://b.example/" }) });
    expect(list.tabs.find((t) => t.id === "t1")?.title).toBe("Banana");
    f.notify("core.event", { type: "tab_changed", tab: tabView("t4", { title: "Cherry" }) });
    f.notify("core.event", { type: "tab_closed", id: "t2", computer: "Studio" });
    f.notify("core.event", { type: "bot_changed", bot: {} }); // not the list's
    expect(seen.at(-1)).toEqual(["t3", "t1", "t4"]);
    expect(seen).toHaveLength(4);

    await list.close();
    expect(f.calls.at(-1)).toEqual(["events.unsubscribe", { areas: ["browser"] }]);
    expect(f.listeners()).toBe(0);
  });

  test("a computer that refuses the events still lists; one that refuses the list says so", async () => {
    const f = fakeLink({ "browser.tabs": () => ({ tabs: [tabView("t1")] }) });
    const list = new TabList(f.link, () => {});
    await list.open();
    expect(list.tabs.map((t) => t.id)).toEqual(["t1"]);
    await list.close();
    expect(f.calls.map((c) => c[0])).toEqual(["events.subscribe", "browser.tabs"]); // nothing to unsubscribe

    const refused = new TabList(fakeLink().link, () => {});
    expect(refused.open()).rejects.toThrow("browser.tabs isn't allowed");
  });

  test("a list closed while its subscribe is in flight unsubscribes once the subscribe answers", async () => {
    let gate!: () => void;
    const answered = new Promise<void>((r) => (gate = r));
    const f = fakeLink({
      "events.subscribe": async () => (await answered, { ok: true }),
      "events.unsubscribe": () => ({ ok: true }),
      "browser.tabs": () => ({ tabs: [] }),
    });
    const list = new TabList(f.link, () => {});
    const opening = list.open();
    await list.close();
    expect(f.calls.map((c) => c[0])).toEqual(["events.subscribe"]);
    gate();
    await opening;
    expect(f.calls.map((c) => c[0])).toEqual(["events.subscribe", "events.unsubscribe"]);
  });

  test("tabs are read tolerantly; owners and titles are said plainly", () => {
    expect(readTab({ id: "t", computer: "c", owner: { kind: "alien" } })).toBeNull();
    const t = readTab({ id: "t", computer: "c", owner: { kind: "session", session: "s1" }, place: "elsewhere" }) as BrowserTab;
    expect(t.place).toBe("headless");
    expect(tabTitle(t)).toBe("New tab");
    expect(tabTitle({ ...t, url: "https://x.example/" })).toBe("https://x.example/");
    expect(ownerLabel({ kind: "bot", bot: "alpha" }, new Map([["alpha", "Alpha"]]))).toBe("Alpha");
    expect(ownerLabel({ kind: "bot", bot: "beta" })).toBe("beta");
    expect(ownerLabel({ kind: "session", session: "s" })).toBe("A coding session");
    expect(ownerLabel({ kind: "plugin", plugin: "moss/x" })).toBe("Plugin moss/x");
    expect(ownerLabel({ kind: "user" })).toBe("You");
  });
});

function watcher(f: ReturnType<typeof fakeLink>, inbox: TabStreamInbox, tab = "t1") {
  const states: WatchState["kind"][] = [];
  const pictures: number[] = [];
  const w = new TabWatch(f.link, inbox, tab, {
    codecs: ["h264", "jpeg"],
    decoders: images(),
    onState: (s) => states.push(s.kind),
    onPicture: (p: TabPicture) => pictures.push(p.height),
  });
  return { w, states, pictures };
}

describe("watching a tab", () => {
  test("asks for the stream with what it decodes, takes the stream even before the answer, and leaves cleanly", async () => {
    let early: ReturnType<ReturnType<typeof fakeLink>["open"]> | undefined;
    const f = fakeLink({
      "browser.stream": (p) => {
        // The computer opens the link stream before its answer arrives.
        if (p.on === true) early = f.open({ v: 1, stream: "st_1", tab: "t1", computer: "Studio" });
        return p.on === true ? { stream: "st_1" } : {};
      },
    });
    const inbox = new TabStreamInbox(f.link);
    const { w, states, pictures } = watcher(f, inbox);
    await w.start();
    expect(f.calls[0]).toEqual(["browser.stream", { id: "t1", on: true, codecs: ["h264", "jpeg"] }]);
    early!.send(config());
    early!.send(picture(7));
    await tick();
    expect(states).toEqual(["starting", "live"]);
    expect(pictures).toEqual([7]);

    // Another stream for the same tab, or one for a tab nobody watches, is refused.
    expect(f.open({ v: 1, stream: "st_2", tab: "t1", computer: "Studio" }).aborted).toEqual(["not wanted"]);
    expect(f.open({ v: 1, stream: "st_3", tab: "t9", computer: "Studio" }).aborted).toEqual(["not wanted"]);

    await w.leave();
    await w.leave();
    expect(f.calls.filter((c) => c[1].on === false)).toEqual([["browser.stream", { id: "t1", on: false }]]);
    early!.send(picture(8));
    await tick();
    expect(pictures).toEqual([7]); // nothing after leaving
    expect(early!.aborted).toEqual(["can't show it"]);
  });

  test("the tab closing, or its stream finishing unexplained, is said; neither sends a stop", async () => {
    const f = fakeLink({ "browser.stream": () => ({ stream: "st" }) });
    const inbox = new TabStreamInbox(f.link);
    const a = watcher(f, inbox, "t1");
    await a.w.start();
    const sa = f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    sa.send(new Uint8Array([...config(), ...ended("closed")]));
    expect(a.states.at(-1)).toBe("ended");
    expect(a.w.state).toEqual({ kind: "ended", reason: "closed" });

    const b = watcher(f, inbox, "t2");
    await b.w.start();
    f.open({ v: 1, stream: "st", tab: "t2", computer: "Studio" }).finish();
    expect(b.w.state).toEqual({ kind: "ended", reason: "failed", message: "the stream ended without saying why" });
    await a.w.leave();
    await b.w.leave();
    expect(f.calls.filter((c) => c[1].on === false)).toEqual([]);
  });

  test("a refused stream fails without a stop; a codec this browser can't decode stops the computer's stream", async () => {
    const refused = fakeLink();
    const r = watcher(refused, new TabStreamInbox(refused.link));
    await r.w.start();
    expect(r.w.state).toEqual({ kind: "failed", message: "browser.stream isn't allowed" });
    expect(refused.calls).toHaveLength(1);

    const f = fakeLink({ "browser.stream": () => ({ stream: "st" }) });
    const v = watcher(f, new TabStreamInbox(f.link));
    await v.w.start();
    const s = f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    s.send(config("vp8"));
    expect(v.w.state).toEqual({ kind: "failed", message: "this browser can't decode vp8 video" });
    expect(s.aborted).toEqual(["can't show it"]);
    await tick();
    expect(f.calls.at(-1)).toEqual(["browser.stream", { id: "t1", on: false }]);
  });

  test("a link stream that breaks is a failure, and the computer's stream is stopped", async () => {
    const f = fakeLink({ "browser.stream": () => ({ stream: "st" }) });
    const w = watcher(f, new TabStreamInbox(f.link));
    await w.w.start();
    f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" }).finish(new Error("the stream's channel closed"));
    expect(w.w.state).toEqual({ kind: "failed", message: "the stream broke: the stream's channel closed" });
    await tick();
    expect(f.calls.at(-1)).toEqual(["browser.stream", { id: "t1", on: false }]);
  });

  test("streams go by id: an old stream arriving late after leaving and watching again is refused", async () => {
    let n = 0;
    const f = fakeLink({ "browser.stream": (p) => (p.on === true ? { stream: `st_${++n}` } : {}) });
    const inbox = new TabStreamInbox(f.link);
    const first = watcher(f, inbox);
    await first.w.start();
    await first.w.leave();

    // Watch again; the first watch's stream turns up only now, before and after the second answer.
    let gate!: () => void;
    const answered = new Promise<void>((r) => (gate = r));
    const g = fakeLink({ "browser.stream": async (p) => (p.on === true ? (await answered, { stream: "st_2" }) : {}) });
    const inbox2 = new TabStreamInbox(g.link);
    const again = watcher(g, inbox2);
    const starting = again.w.start();
    await tick();
    const lateBefore = g.open({ v: 1, stream: "st_1", tab: "t1", computer: "Studio" });
    const mine = g.open({ v: 1, stream: "st_2", tab: "t1", computer: "Studio" });
    mine.send(config()); // held until the answer
    mine.send(picture(5));
    expect(again.pictures).toEqual([]);
    gate();
    await starting;
    await tick();
    expect(lateBefore.aborted).toEqual(["not wanted"]);
    expect(mine.aborted).toEqual([]);
    expect(again.pictures).toEqual([5]); // what was held is shown once the answer names it
    const lateAfter = g.open({ v: 1, stream: "st_1", tab: "t1", computer: "Studio" });
    expect(lateAfter.aborted).toEqual(["not wanted"]);
    mine.send(picture(6));
    await tick();
    expect(again.pictures).toEqual([5, 6]);

    // And on the first link: the old stream arriving after the second watch there answered is refused too.
    const second = watcher(f, inbox);
    await second.w.start();
    expect(f.open({ v: 1, stream: "st_1", tab: "t1", computer: "Studio" }).aborted).toEqual(["not wanted"]);
    const current = f.open({ v: 1, stream: "st_2", tab: "t1", computer: "Studio" });
    current.send(new Uint8Array([...config(), ...picture(9)]));
    await tick();
    expect(second.pictures).toEqual([9]);
  });

  test("a held stream that ended before the answer is still said; leaving before the answer refuses what was held", async () => {
    let gate!: () => void;
    const answered = new Promise<void>((r) => (gate = r));
    const f = fakeLink({ "browser.stream": async (p) => (p.on === true ? (await answered, { stream: "st" }) : {}) });
    const inbox = new TabStreamInbox(f.link);
    const w = watcher(f, inbox);
    const starting = w.w.start();
    await tick();
    const s = f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    s.send(new Uint8Array([...config(), ...ended("closed")]));
    s.finish();
    gate();
    await starting;
    expect(w.w.state).toEqual({ kind: "ended", reason: "closed" });

    let gate2!: () => void;
    const answered2 = new Promise<void>((r) => (gate2 = r));
    const g = fakeLink({ "browser.stream": async (p) => (p.on === true ? (await answered2, { stream: "st" }) : {}) });
    const left = watcher(g, new TabStreamInbox(g.link));
    const starting2 = left.w.start();
    await tick();
    const held = g.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    await left.w.leave();
    expect(held.aborted).toEqual(["not wanted"]);
    gate2();
    await starting2;
    expect(g.calls.map((c) => c[1].on)).toEqual([true, false]);
  });

  test("leaving before the codecs are known asks nothing; an answer without a stream fails", async () => {
    const f = fakeLink({ "browser.stream": () => ({}) });
    const inbox = new TabStreamInbox(f.link);
    let resolve!: (c: ("h264" | "jpeg")[]) => void;
    const w = new TabWatch(f.link, inbox, "t1", { codecs: new Promise((r) => (resolve = r)), decoders: images(), onState: () => {}, onPicture: () => {} });
    const starting = w.start();
    await w.leave();
    resolve(["jpeg"]);
    await starting;
    expect(f.calls).toEqual([]);

    const none = watcher(f, inbox);
    await none.w.start();
    expect(none.w.state).toEqual({ kind: "failed", message: "the computer didn't start a stream" });
  });

  test("when the meta asks for acks, every frame taken (decoded or dropped) is acked in order; config and ended never", async () => {
    const f = fakeLink({ "browser.stream": () => ({ stream: "st" }) });
    const inbox = new TabStreamInbox(f.link);
    const w = watcher(f, inbox);
    await w.w.start();
    const s = f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio", acks: true });
    // A frame before any config (dropped), then a config, two pictures, and the end.
    s.send(stamped(1, 5));
    s.send(new Uint8Array([...config(), ...stamped(2, 1_762_500_000_123_456), ...stamped(3, 33_333)]));
    s.send(ended("stopped"));
    await tick();
    expect(s.written).toEqual([ackBytes(5), ackBytes(1_762_500_000_123_456), ackBytes(33_333)]);

    // Without `acks` in the meta, nothing is written back.
    const g = fakeLink({ "browser.stream": () => ({ stream: "st" }) });
    const quiet = watcher(g, new TabStreamInbox(g.link));
    await quiet.w.start();
    const q = g.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    q.send(new Uint8Array([...config(), ...stamped(4, 7)]));
    await tick();
    expect(q.written).toEqual([]);
  });

  test("frames held before the answer are acked once the answer names their stream, before newer ones", async () => {
    let gate!: () => void;
    const answered = new Promise<void>((r) => (gate = r));
    const f = fakeLink({ "browser.stream": async (p) => (p.on === true ? (await answered, { stream: "st" }) : {}) });
    const w = watcher(f, new TabStreamInbox(f.link));
    const starting = w.w.start();
    await tick();
    const s = f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio", acks: true });
    s.send(new Uint8Array([...config(), ...stamped(1, 10)]));
    s.send(stamped(2, 20));
    await tick();
    expect(s.written).toEqual([]);
    gate();
    await starting;
    s.send(stamped(3, 30));
    await tick();
    expect(s.written).toEqual([ackBytes(10), ackBytes(20), ackBytes(30)]);
  });
});

describe("a tab as the person sees it", () => {
  const still = (n: number, number = n) => ({ image: { number, width: 640, height: n, data: btoa(String.fromCharCode(...jpegOf(n))) } });
  function view(answers: Parameters<typeof fakeLink>[0]) {
    const f = fakeLink({ "browser.stream": (p) => (p.on === true ? { stream: "st" } : {}), "browser.take": () => ({ ok: true }), "browser.giveBack": () => ({ ok: true }), ...answers });
    const pictures: number[] = [], said: string[] = [];
    const v = new TabViewer(f.viewer, new TabStreamInbox(f.link), "t1", {
      codecs: ["jpeg"], decoders: images(), paceMs: 5, onPicture: (p) => pictures.push(p.height),
      onChange: (s, held, note) => {
        const line = [s.kind, ...(s.kind === "pictures" && s.loading ? ["loading"] : []), ...(held ? ["held"] : []), ...(note !== undefined ? [note] : [])].join(", ");
        if (said.at(-1) !== line) said.push(line);
      },
    });
    const streams = () => f.calls.filter((c) => c[0] === "browser.stream").map((c) => c[1].on);
    return { f, v, pictures, said, streams };
  }
  const until = async (holds: () => boolean) => { for (let i = 0; i < 400 && !holds(); i++) await new Promise((r) => setTimeout(r, 5)); expect(holds()).toBe(true); };

  test("opening it shows its newest picture and each new one, and starts no stream; a page not pictured yet is loading", async () => {
    let n = 3, loading = false;
    const w = view({ "browser.picture": (p) => (loading ? { loading: true } : p.after === n ? {} : still(n)) });
    void w.v.start();
    await until(() => w.pictures.length === 1 && w.f.calls.length > 3);
    loading = true;
    await until(() => w.said.at(-1) === "pictures, loading");
    [n, loading] = [4, false];
    await until(() => w.pictures.length === 2);
    expect(w.pictures).toEqual([3, 4]);
    await until(() => w.said.length === 4);
    expect(w.said).toEqual(["starting", "pictures", "pictures, loading", "pictures"]);
    expect(w.streams()).toEqual([]);
    expect(w.f.calls.slice(0, 2)).toEqual([["browser.picture", { id: "t1" }], ["browser.picture", { id: "t1", after: 3 }]]);
    await w.v.leave();
    expect(w.streams()).toEqual([]);
  });

  test("switching tabs pauses pictures, including a late picture, and coming back resumes them", async () => {
    let finish!: (value: ReturnType<typeof still>) => void;
    const pending = new Promise<ReturnType<typeof still>>((done) => { finish = done; });
    const w = view({ "browser.picture": () => w.f.calls.length === 1 ? pending : still(9) });
    w.v.setVisible(false);
    const running = w.v.start();
    await tick();
    expect(w.f.calls).toHaveLength(0);
    w.v.setVisible(true);
    await until(() => w.f.calls.length === 1);
    w.v.setVisible(false);
    finish(still(3));
    await new Promise((done) => setTimeout(done, 30));
    expect(w.f.calls).toHaveLength(1);
    expect(w.pictures).toEqual([]);
    w.v.setVisible(true);
    await until(() => w.pictures.length > 0);
    expect(w.pictures[0]).toBe(9);
    w.v.setVisible(false);
    await w.v.leave();
    await running;
  });

  test("Take over starts the stream and the person's input; Give back ends both, and it is pictures again", async () => {
    const w = view({ "browser.picture": (p) => (p.after === 3 ? {} : still(3)) });
    w.v.send({ kind: "ime", text: "nobody has it" });
    void w.v.start();
    await until(() => w.v.canTakeOver);
    await w.v.takeOver();
    expect(w.f.calls.slice(-2)).toEqual([["browser.stream", { id: "t1", on: true, codecs: ["jpeg"] }], ["browser.take", { id: "t1", stream: "st" }]]);
    w.v.send({ kind: "ime", text: "before the page is here" });
    const s = w.f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    s.send(new Uint8Array([...config(), ...picture(9)]));
    await until(() => w.said.at(-1) === "live, held");
    expect(w.v.size).toEqual({ width: 1280, height: 800 });
    expect(w.pictures).toEqual([3, 9]);
    w.v.send({ kind: "mouse", type: "down", x: 1, y: 2 }, { kind: "ime", text: "a".repeat(700) }, { kind: "key", type: "down", key: "Enter" });
    await tick();
    expect(w.f.inputs.map((i) => [i.meta, i.lines])).toEqual([[{ stream: "st" }, [
      { kind: "mouse", type: "down", x: 1, y: 2 }, { kind: "ime", text: "a".repeat(600) }, { kind: "ime", text: "a".repeat(100) }, { kind: "key", type: "down", key: "Enter" },
    ]]]);
    w.f.inputs[0]!.say('{"error":"The page isn\'t taking this.","code":"input_failed"}\n');
    expect(w.said.at(-1)).toBe("live, held, The page isn't taking this.");
    await w.v.giveBack();
    await until(() => w.pictures.length === 3);
    expect(w.v.state).toEqual({ kind: "pictures" });
    expect([w.v.held, w.f.inputs[0]!.ended, w.streams()]).toEqual([false, true, [true, false]]);
    expect(w.f.calls.filter((c) => c[0] === "browser.giveBack")).toHaveLength(1);
    await w.v.leave();
    expect(w.streams()).toEqual([true, false]);
  });

  test("giving back on the computer returns the viewer to pictures and drops further input", async () => {
    const w = view({ "browser.picture": () => still(3) });
    void w.v.start();
    await until(() => w.v.canTakeOver);
    await w.v.takeOver();
    const s = w.f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" });
    s.send(new Uint8Array([...config(), ...picture(9)]));
    await until(() => w.said.at(-1) === "live, held");
    s.send(ended("stopped"));
    await until(() => w.said.at(-1) === "pictures, The tab was given back.");
    w.v.send({ kind: "ime", text: "after" });
    await tick();
    expect([w.v.held, w.f.inputs[0]!.ended, w.f.inputs[0]!.lines]).toEqual([false, true, []]);
    expect(w.v.canTakeOver).toBe(true);
    await w.v.leave();
  });

  test("leaving a tab that is held gives it back and ends its stream; one that can't be taken over is said and not streamed", async () => {
    const w = view({ "browser.picture": () => still(3) });
    void w.v.start();
    await until(() => w.v.canTakeOver);
    await w.v.takeOver();
    await w.v.leave();
    expect(w.f.calls.slice(-2)).toEqual([["browser.giveBack", { id: "t1" }], ["browser.stream", { id: "t1", on: false }]]);

    const r = view({ "browser.picture": () => still(3), "browser.take": () => { throw new Error("no"); } });
    void r.v.start();
    await until(() => r.v.canTakeOver);
    await r.v.takeOver();
    expect(r.said.at(-1)).toBe("pictures, This tab can't be taken over right now.");
    expect([r.v.held, r.f.inputs.length, r.streams()]).toEqual([false, 0, [true, false]]);
    await r.v.leave();
  });

  test("an older computer's tab is streamed as before; a closed one is said, and one out of reach comes back by itself", async () => {
    const old = view({});
    await old.v.start();
    expect(old.streams()).toEqual([true]);
    old.f.open({ v: 1, stream: "st", tab: "t1", computer: "Studio" }).send(new Uint8Array([...config(), ...picture(9)]));
    await until(() => old.said.at(-1) === "live");
    expect(old.v.canTakeOver).toBe(true);
    await old.v.leave();

    let fails: string | undefined;
    const w = view({ "browser.picture": () => { if (fails !== undefined) throw new LinkError(fails as "offline", fails); return still(3); } });
    void w.v.start();
    await until(() => w.said.at(-1) === "pictures");
    fails = "offline";
    await until(() => w.said.at(-1) === "failed");
    fails = undefined;
    await until(() => w.said.at(-1) === "pictures");
    fails = "not_found";
    await until(() => w.v.state.kind === "ended");
    expect(w.v.state).toEqual({ kind: "ended", reason: "closed" });
    expect(w.streams()).toEqual([]);
    await w.v.leave();
  });

  test("a letter is text, a named key or a letter with Control a key", () => {
    const e = (key: string, more: object = {}) => keyInput({ type: "keydown", key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...more });
    expect(e("a")).toEqual({ kind: "ime", text: "a" });
    expect(e("a", { type: "keyup" })).toBeUndefined();
    expect(e("ArrowUp")).toEqual({ kind: "key", type: "down", key: "Up" });
    expect(e("Enter", { type: "keyup" })).toEqual({ kind: "key", type: "up", key: "Enter" });
    expect(e("a", { ctrlKey: true })).toEqual({ kind: "key", type: "down", key: "a", modifiers: ["control"] });
    expect(e("Shift", { shiftKey: true })).toBeUndefined();
  });
});
