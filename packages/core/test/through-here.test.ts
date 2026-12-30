// A page and a screen of another environment on a phone (links/through-here.ts): the phone is linked to Desk alone, the page and the display are Studio's.
// Three devices on the in-memory link, the calls through Desk's one door to Studio's own handlers, the browser's and the screen's real parts on Studio.
import { afterEach, expect, test } from "bun:test";
import { ERR, SCREEN_STREAM_LABEL, type TabInputEvent } from "@waifucave/moss-protocol";
import { BrowserService } from "../src/browser";
import { browserTakeHandlers, browserViewerHandlers } from "../src/browser/methods";
import { RemoteTake } from "../src/browser/remote-take";
import { encodeStreamAck, STREAM_LINK_LABEL, StreamFrameReader } from "../src/browser/stream";
import type { LinkStream } from "../src/contracts/link-transport";
import { FakeLinkNetwork } from "../src/contracts/fakes/link-transport";
import { OneDoor } from "../src/links/one-door";
import { ThroughHere } from "../src/links/through-here";
import type { MethodHandler } from "../src/rpc/handler";
import { mountScreen } from "../src/screen/mount";
import { actHere, KeptThere } from "../src/sessions/kept-there";
import { OlderPlace } from "../src/agents/older-place";
import { FakeApp } from "./browser/fakes";
import { configFrame, FakeHelper, frameBytes, until } from "./screen/fakes";

const offs: (() => void)[] = [];
afterEach(() => { for (const off of offs.splice(0).reverse()) off(); });
const PHONES = ["phoneone000000000000", "phonetwo000000000000"] as const;
const RECORD = { kind: "phone", publicKey: "key", answerKey: { publicKey: "answers", held: "none" } } as const;

function world(o: { older?: true; relay?: true } = {}) {
  const net = new FakeLinkNetwork();
  const phone = (device: string) => (PHONES as readonly string[]).includes(device);
  // Studio: its browser, its screen, and the calls of the environments that carry them here.
  const live = new ThroughHere({ transport: net.endpoint("studio"), phone }), app = new FakeApp(), helper = new FakeHelper(), input: TabInputEvent[] = [];
  const pages = new BrowserService({ computer: "Studio", app: () => app, shrinkPicture: async (bytes: Uint8Array) => ({ width: 640, height: 400, data: Buffer.from(bytes).toString("base64") }) } as never);
  pages.serveStreams({ transport: live.transport } as never);
  const take = new RemoteTake({ service: pages, transport: live.transport, hostInput: async (_tab, events) => { input.push(...events); return true; } });
  const about = { self: () => "Studio", relayed: (viewer: string, on: boolean) => live.relayed(viewer, on) };
  const screen = mountScreen({ transport: live.transport, helper: { spawn: helper.spawn }, away: async () => [], ...about });
  const doors = { ...browserViewerHandlers({ service: pages, ...about }), ...browserTakeHandlers({ take, self: about.self }), ...screen.handlers } as Record<string, MethodHandler>;
  // Desk: the phone's own environment, with a browser and a screen of its own.
  const deskLive = new ThroughHere({ transport: net.endpoint("desk"), phone });
  const deskPages = new BrowserService({ computer: "Desk", app: () => new FakeApp() } as never);
  const deskScreen = mountScreen({ transport: deskLive.transport, helper: { unavailable: "none here" }, away: async () => [], self: () => "Desk", remote: { deviceOf: () => "studio", call: async () => ({}) } });
  deskPages.serveElsewhere({ transport: deskLive.transport, computer: () => undefined, open: async () => { throw new Error("no"); }, call: async () => ({}) } as never);
  const own = { ...browserViewerHandlers({ service: deskPages, self: () => "Desk" }), ...deskScreen.handlers } as Record<string, MethodHandler>;
  const there = new KeptThere({
    host: { get: () => undefined, runsElsewhere: () => false, watch: () => () => {} } as never, others: () => ["Studio"], up: () => true, send: async () => ({ seq: 0 }),
    ask: async (_computer, _call, act) => { if (o.older) throw new OlderPlace("refused", "Studio's MOSS is older"); return actHere({ host: { get: () => undefined, keptHere: () => false } as never, method: (name) => doors[name], self: () => ({ name: "Studio", level: "ask" }), record: () => RECORD as never }, act, "desk"); },
  });
  const door = new OneDoor({ there: () => there, phoneMay: () => true, along: Object.fromEntries(["browser.stream", "screen.watch"].map((m) => [m, () => (o.relay ? { relayed: true } : {})])) });
  offs.push(() => { take.dispose(); screen.close(); deskScreen.close(); pages.dispose(); deskPages.dispose(); });
  /** What a phone holds of the streams opened to it, by label. */
  const phoneAt = (device: string) => {
    const t = net.endpoint(device), got: { stream: LinkStream; meta: Record<string, unknown>; bytes: Uint8Array[]; ended: boolean }[] = [];
    for (const label of [STREAM_LINK_LABEL, SCREEN_STREAM_LABEL]) t.onStream(label, (stream, meta, from) => {
      expect(from).toBe("desk");
      const s = { stream, meta: meta as Record<string, unknown>, bytes: [] as Uint8Array[], ended: false };
      stream.onData((b) => void s.bytes.push(b)); stream.onEnd(() => { s.ended = true; }); got.push(s);
    });
    const caller = { kind: "user", client: "ios", device } as const;
    const call = <T>(method: string, params: object) => door.through(method, params, caller, () => own[method]!(params, { caller })) as Promise<T>;
    return { t, got, call, press: async (label: string, stream: string, line: object) => { const s = (await t.connect("desk")).openStream(label, "control", { stream }); await s.write(new TextEncoder().encode(`${JSON.stringify(line)}\n`)); return s; } };
  };
  return { net, app, helper, input, pages, phoneAt };
}
const kinds = (bytes: Uint8Array[]): string[] => { const r = new StreamFrameReader(); return bytes.flatMap((b) => r.push(b)).map((c) => c.kind); };

test("a phone lists another environment's displays, watches one and drives it, through the environment it is linked to", async () => {
  const w = world(), p = w.phoneAt(PHONES[0]);
  const listed = await p.call<{ computer: string; displays: { id: number }[] }>("screen.displays", { computer: "Studio" });
  expect([listed.computer, listed.displays.map((d) => d.id)]).toEqual(["Studio", [1, 2]]);
  const { stream } = await p.call<{ stream: string }>("screen.watch", { computer: "Studio", display: 1 });
  await until(() => p.got.length === 1);
  expect(p.got[0]!.meta).toMatchObject({ stream, display: 1 });
  expect(p.got[0]!.meta["for"]).toBeUndefined();
  w.helper.video(configFrame());
  w.helper.video(frameBytes(true, 1000));
  await until(() => kinds(p.got[0]!.bytes).includes("frame"));
  // The phone's acknowledgement paces Studio's window, and its press reaches Studio's screen.
  await p.got[0]!.stream.write(encodeStreamAck(1000));
  await p.press("screen.control", stream, { kind: "down", button: "left", x: 10, y: 20 });
  await until(() => w.helper.received.some((op) => JSON.stringify(op).includes("down")));
  await p.call("screen.stop", { computer: "Studio", stream });
  await until(() => p.got[0]!.ended);
});

test("two phones of the same environment each have their own view of one display; one that goes takes only its own", async () => {
  const w = world(), one = w.phoneAt(PHONES[0]), two = w.phoneAt(PHONES[1]);
  await one.call("screen.watch", { computer: "Studio", display: 1 });
  await two.call("screen.watch", { computer: "Studio", display: 1 });
  await until(() => one.got.length === 1 && two.got.length === 1);
  expect(one.got[0]!.meta["stream"]).not.toBe(two.got[0]!.meta["stream"]);
  w.helper.video(configFrame());
  w.helper.video(frameBytes(true, 1000));
  await until(() => [one, two].every((p) => kinds(p.got[0]!.bytes).includes("frame")));
  one.got[0]!.stream.end();
  w.helper.video(frameBytes(true, 2000));
  await until(() => kinds(two.got[0]!.bytes).filter((k) => k === "frame").length === 2);
  expect(two.got[0]!.ended).toBe(false);
});

test("a phone watches a page of another environment, takes it over, types in it and gives it back", async () => {
  const w = world(), p = w.phoneAt(PHONES[0]);
  const tab = await w.pages.open({ kind: "user" }, { owner: { kind: "user" }, url: "https://example.com/" } as never);
  const listed = await p.call<{ computer: string; tabs: { id: string }[] }>("browser.watchable", { computer: "Studio" });
  expect([listed.computer, listed.tabs.map((t) => t.id)]).toEqual(["Studio", [tab.id]]);
  // Watched, it is its picture: nothing comes on the link but the answer.
  w.app.answers.screenshot = { format: "png", width: 1280, height: 800, data: "AAAA" };
  expect(await p.call("browser.picture", { computer: "Studio", id: tab.id })).toEqual({ image: { number: 1, width: 640, height: 400, data: "AAAA" } });
  expect(await p.call("browser.picture", { computer: "Studio", id: tab.id, after: 1 })).toEqual({});
  expect([p.got.length, w.app.commands.filter((c) => c.command.kind === "stream").length]).toEqual([0, 0]);
  const { stream } = await p.call<{ stream: string }>("browser.stream", { computer: "Studio", id: tab.id, on: true, codecs: ["jpeg"] });
  await until(() => p.got.length === 1);
  await p.call("browser.take", { computer: "Studio", id: tab.id, stream });
  expect(w.pages.tabs({ kind: "user" })[0]!.heldByUser).toBe(true);
  await p.press("browser.input", stream, { kind: "key", type: "down", key: "a", code: "KeyA" });
  await until(() => w.input.length === 1);
  await p.call("browser.giveBack", { computer: "Studio", id: tab.id });
  expect(w.pages.tabs({ kind: "user" })[0]!.heldByUser).toBe(false);
});

test("the phone's own link to its environment runs through a relay: the other one sends what a relay carries", async () => {
  const w = world({ relay: true }), p = w.phoneAt(PHONES[0]);
  expect(await p.call("screen.watch", { computer: "Studio", display: 1 })).toMatchObject({ relayed: true });
});

test("without a name, or with its own, it is the environment the phone is linked to; one whose MOSS is older is said, never shown as another's", async () => {
  const w = world({ older: true }), p = w.phoneAt(PHONES[0]);
  expect(await p.call("screen.displays", {})).toMatchObject({ computer: "Desk", displays: [] });
  expect(await p.call("screen.displays", { computer: "Desk" })).toMatchObject({ computer: "Desk" });
  // (By this code the phone knows it as an older one, which it watches by its stream.)
  expect(await p.call("browser.picture", { computer: "Studio", id: "tab_1" }).then(() => "shown", (e: Error & { code?: unknown }) => e.code)).toBe(ERR.INVALID_REQUEST);
  const why = (method: string, params: object) => p.call(method, params).then(() => "shown", (e: Error) => e.message);
  expect(await why("screen.displays", { computer: "Studio" })).toBe("Studio can't be shown from here. If it is one of your environments, update MOSS on it.");
  expect(await why("browser.watchable", { computer: "Studio" })).toBe("Studio can't be shown from here. If it is one of your environments, update MOSS on it.");
});
