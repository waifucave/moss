// The screen panel in MOSS Code, under happy-dom with a fake layer (no engine, no window drawn): the computers to pick from, a computer's displays,
// a press on Watch, the live view with its input, the relay notice, and the session ending on both computers when the person stops it or the
// panel goes. The viewer's own rows are the SDK's (`packages/plugin-sdk/test/screen-viewer.test.ts`); the session's are `session.test.ts`.
import { fakeCore, computerView, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { RELAY_NOTICE } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ScreenPanel } from "../client/ScreenPanel";

/** The frames of one send, cut by their own lengths (what gathers during a send goes together in the next). */
const framesOf = (b: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length;) { const end = at + 16 + new DataView(b.buffer, b.byteOffset + at, 16).getUint32(12); out.push(b.slice(at, end)); at = end; }
  return out;
};

afterEach(cleanup);
const sleep = (ms = 10) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const DISPLAY = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };
const utf8 = new TextEncoder();
function frame(kind: number, flags: number, ts: bigint, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const out = new Uint8Array(16 + payload.byteLength);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1); v.setUint8(1, kind); v.setUint8(2, flags); v.setBigInt64(4, ts); v.setUint32(12, payload.byteLength);
  out.set(payload, 16);
  return out;
}
const stillsConfig = () => frame(1, 0, 0n, utf8.encode(JSON.stringify({ codec: "jpeg", width: 960, height: 540, codecString: "jpeg" })));
const still = (ts: bigint) => frame(2, 1, ts, new Uint8Array([0xff, 0xd8]));

function rig(watch: Record<string, unknown> = {}, computers = [computerView("Laptop", { link: "self" }), computerView("Studio"), computerView("Office", { state: "offline" })]) {
  const written: Uint8Array[] = [];
  const ended = { writer: false, reader: false };
  const queue: (Uint8Array | null)[] = [];
  let wake: (() => void) | undefined;
  const push = (v: Uint8Array | null) => { queue.push(v); wake?.(); };
  const streams = {
    fromEngine: async () => ({
      getReader: () => ({
        read: async () => { while (queue.length === 0) await new Promise<void>((r) => { wake = r; }); const v = queue.shift()!; return v === null ? { done: true } : { done: false, value: v }; },
        cancel: async () => { ended.reader = true; push(null); },
      }),
    }),
    intoEngine: async () => ({ getWriter: () => ({ write: async (c: Uint8Array) => { written.push(...framesOf(c)); }, close: async () => { ended.writer = true; } }) }),
  };
  const core = fakeCore({
    "screen.remote.displays": () => ({ displays: [DISPLAY] }),
    "screen.remote.watch": () => ({ session: "sr_1", viewer: "tok", window: 2, only: DISPLAY, ...watch }),
    "screen.remote.stop": () => ({ ok: true }),
  });
  // One API object for the layer's life: a new one on each render would be a new `api` for the panel every time.
  const api = { computers: { list: async () => computers }, streams };
  const runtime = runtimeWith({ api: () => api, core: () => core });
  const decoders = { decodeImage: async () => ({ image: {} as CanvasImageSource, width: 960, height: 540, close() {} }) };
  const treeOf = (props?: Record<string, unknown>) => <TestLayer runtime={runtime}><ScreenPanel {...(props !== undefined ? { props } : {})} hooks={{ decoders, player: () => ({ packet() {}, close() {} }), moveEveryMs: 0 }} /></TestLayer>;
  const tree = treeOf();
  const stops = () => core.calls.filter((c) => c.method === "screen.remote.stop");
  return { tree, treeOf, core, written, push, stops, ended };
}
const acks = (w: Uint8Array[]) => w.filter((b) => b[1] === 4).map((b) => new DataView(b.buffer, b.byteOffset).getBigInt64(4));
const inputs = (w: Uint8Array[]) => w.filter((b) => b[1] === 6).map((b) => JSON.parse(new TextDecoder().decode(b.slice(16))));

async function watching(r: ReturnType<typeof rig>) {
  const view = render(r.tree);
  await sleep();
  await act(async () => { fireEvent.click(view.container.querySelector("[data-computer=Studio]")!); });
  await sleep(30);
  return view;
}

describe("the screen panel", () => {
  test("the person's other environments are listed, this one left out and an off one not pickable", async () => {
    const r = rig();
    const view = render(r.tree);
    await sleep();
    const rows = [...view.container.querySelectorAll("[data-computer]")] as HTMLButtonElement[];
    expect(rows.map((e) => [e.getAttribute("data-computer"), e.disabled])).toEqual([["Studio", false], ["Office", true]]);
  });

  test("an environment with no other environment says so", async () => {
    const r = rig({}, [computerView("Laptop", { link: "self" })]);
    const view = render(r.tree);
    await sleep();
    expect(view.container.querySelector("[data-screen-none]")).not.toBeNull();
  });

  test("one press on an environment with one display is its live view, asked for by this plugin as the viewer", async () => {
    const r = rig({ away: ["After a restart someone has to sign in there first."] });
    const view = await watching(r);
    expect(r.core.calls.map((c) => [c.method, c.params])).toEqual([["screen.remote.watch", { computer: "Studio", window: 8, viewerPlugin: "moss/screen-view" }]]);
    expect(view.container.querySelector("[data-screen-view]")).not.toBeNull();
    // What doesn't work while no one is there stands under the screen.
    expect(view.container.querySelector("[data-screen-away] li")!.textContent).toBe("After a restart someone has to sign in there first.");
  });

  test("several displays are listed under the environment, and a press on one opens it; there is no Refresh", async () => {
    const r = rig();
    r.core.call = async (method: string, params?: any) => {
      r.core.calls.push({ method, params });
      return params?.display === undefined && method === "screen.remote.watch" ? { displays: [DISPLAY, { ...DISPLAY, id: 2, main: false, width: 1920, height: 1080 }] } : { session: "sr_1", viewer: "tok", window: 2 };
    };
    const view = await watching(r);
    expect(view.container.querySelector("[data-screen-view]")).toBeNull();
    const rows = [...view.container.querySelectorAll("[data-display]")];
    expect(rows.map((e) => e.textContent)).toEqual(["Main display 1440 by 900", "Display 1920 by 1080"]);
    expect([...view.container.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Refresh");
    await act(async () => { fireEvent.click(rows[1]!); });
    await sleep(30);
    expect(r.core.calls.at(-1)!.params).toMatchObject({ computer: "Studio", display: 2 });
    expect(view.container.querySelector("[data-screen-view]")).not.toBeNull();
  });

  test("a still is acknowledged, the view goes live, and a press and a key reach the environment as input in the display's points", async () => {
    const r = rig();
    const view = await watching(r);
    await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(3n)])); });
    await sleep(30);
    expect(acks(r.written)).toEqual([3n]);
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-take]")!); });
    await sleep();
    // The same view goes on: taking over starts nothing again.
    expect(r.core.calls.filter(c => c.method === "screen.remote.watch")).toHaveLength(1);
    const box = view.container.querySelector("[data-screen-view]") as HTMLElement;
    expect(box).toBeTruthy();
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 450, right: 720, bottom: 450, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(box, { clientX: 360, clientY: 225, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.pointerUp(box, { clientX: 360, clientY: 225, button: 0, detail: 1, pointerId: 1 }); });
    const keys = view.container.querySelector("[data-screen-keys]")!;
    await act(async () => { fireEvent.keyDown(keys, { code: "Enter", key: "Enter" }); });
    await sleep();
    expect(inputs(r.written)).toEqual([
      { kind: "down", button: "left", x: 720, y: 450, clicks: 1 },
      { kind: "up", button: "left", x: 720, y: 450, clicks: 1 },
      { kind: "keyDown", code: 36 },
    ]);
  });

  test("a computer that can be heard is heard at once, watching or in control; muted once, the next one is silent too, until it is wanted again", async () => {
    localStorage.clear();
    const heard = async () => {
      const r = rig();
      const view = await watching(r);
      await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(3n)])); });
      await sleep(30);
      expect(view.container.querySelector("[data-screen-sound]")).toBeNull();
      await act(async () => { r.push(frame(5, 0, 0n, utf8.encode(JSON.stringify({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1, sound: true })))); });
      await sleep();
      const button = () => view.container.querySelector("[data-screen-sound]") as HTMLButtonElement;
      const asked = () => inputs(r.written).filter((x) => x.kind === "sound").map((x) => x.on);
      return { view, button, asked, press: () => act(async () => { fireEvent.click(button()); }) };
    };
    const a = await heard();
    expect([a.button().textContent, a.asked()]).toEqual(["Mute", [true]]);
    await act(async () => { fireEvent.click(a.view.container.querySelector("[data-screen-take]")!); });
    expect(a.asked()).toEqual([true]);
    await a.press();
    expect([a.button().textContent, a.asked()]).toEqual(["Sound", [true, false]]);
    a.view.unmount();
    const b = await heard();
    expect([b.button().textContent, b.asked()]).toEqual(["Sound", []]);
    await b.press();
    expect([b.button().textContent, b.asked()]).toEqual(["Mute", [true]]);
    b.view.unmount();
    const c = await heard();
    expect(c.button().textContent).toBe("Mute");
    localStorage.clear();
  });

  test("where one app's sound can be had the button says the choice and its menu has the apps that play; the next screen begins with everything again", async () => {
    localStorage.clear();
    const MUSIC = { app: "com.example.music", name: "Music" };
    const open = async () => {
      const r = rig();
      const view = await watching(r);
      await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(3n)])); });
      await sleep(30);
      const says = async (soundFrom: unknown) => { await act(async () => { r.push(frame(5, 0, 0n, utf8.encode(JSON.stringify({ ev: "stats", path: "lan", fps: 1, kbps: 1, maxKbps: 1, sound: true, soundFrom })))); }); await sleep(); };
      await says({ apps: [MUSIC] });
      const button = () => view.container.querySelector("[data-screen-sound]") as HTMLButtonElement;
      const rows = () => [...view.container.querySelectorAll("[data-menu-item]")].map((n) => `${n.querySelector(".cl-menu__label")!.textContent}${n.getAttribute("aria-checked") === "true" ? " *" : ""}`);
      const pick = async (id: string) => { await act(async () => { fireEvent.click(button()); }); await act(async () => { fireEvent.click(view.container.querySelector(`[data-menu-item="${id}"]`)!); }); };
      return { view, says, button, rows, pick, asked: () => inputs(r.written).filter((x) => x.kind === "sound" || x.kind === "hear") };
    };
    const a = await open();
    expect([a.button().textContent, a.button().getAttribute("aria-label")]).toEqual(["All sound", "Sound: All sound"]);
    await act(async () => { fireEvent.click(a.button()); });
    expect(a.rows()).toEqual(["All sound *", "Only the app in front", "Music", "No sound"]);
    await act(async () => { fireEvent.click(a.button()); });
    await a.pick("app:com.example.music");
    expect([a.button().textContent, a.rows()]).toEqual(["Music", []]);
    // It ends there: it is silent, it says so, and its row stays.
    await a.says({ apps: [], gone: true });
    expect(a.button().textContent).toBe("Music isn't open");
    await act(async () => { fireEvent.click(a.button()); });
    expect(a.rows()).toEqual(["All sound", "Only the app in front", "Music *", "No sound"]);
    await act(async () => { fireEvent.click(a.button()); });
    await a.pick("front");
    await a.pick("none");
    expect(a.button().textContent).toBe("No sound");
    await a.pick("front");
    expect(a.button().textContent).toBe("App in front");
    expect(a.asked()).toEqual([{ kind: "sound", on: true }, { kind: "hear", app: MUSIC.app }, { kind: "hear" }, { kind: "sound", on: false }, { kind: "hear" }]);
    a.view.unmount();
    const b = await open();
    expect([b.button().textContent, b.asked()]).toEqual(["All sound", [{ kind: "sound", on: true }]]);
    localStorage.clear();
  });

  test("it says which screen it shows; floated, it lets go of it and says where it is; given back, it watches that screen again", async () => {
    const r = rig();
    const shown: unknown[] = [];
    const onShown = (x: unknown) => shown.push(x);
    const view = render(r.treeOf({ onShown }));
    await sleep();
    await act(async () => { fireEvent.click(view.container.querySelector("[data-computer=Studio]")!); });
    await sleep(30);
    expect(shown.at(-1)).toEqual({ computer: "Studio", display: { id: 1, width: 1440, height: 900 } });
    view.rerender(r.treeOf({ onShown, floating: true }));
    await sleep(30);
    expect(r.stops()).toHaveLength(1);
    expect(view.container.querySelector("[data-screen-floating]")).not.toBeNull();
    expect(view.container.querySelector("[data-screen-view]")).toBeNull();
    view.rerender(r.treeOf({ onShown, floating: false, pick: { computer: "Studio", display: { id: 1, width: 1440, height: 900 }, n: 1 } }));
    await sleep(30);
    expect(r.core.calls.at(-1)).toMatchObject({ method: "screen.remote.watch", params: { computer: "Studio", display: 1 } });
    expect(view.container.querySelector("[data-screen-view]")).not.toBeNull();
  });

  test("in control the bar says so, and Only watch goes back without ending the session, letting go of what is held", async () => {
    const r = rig();
    const view = await watching(r);
    await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(3n)])); });
    await sleep(30);
    expect(view.container.querySelector("[data-screen-control]")).toBeNull();
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-take]")!); });
    expect(view.container.querySelector("[data-screen-control]")!.textContent).toBe("You're in control");
    const keys = view.container.querySelector("[data-screen-keys]")!;
    await act(async () => { fireEvent.keyDown(keys, { code: "KeyA", key: "a" }); });
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-give-back]")!); });
    await sleep();
    expect(inputs(r.written).filter((i) => i.kind === "keyDown" || i.kind === "keyUp").map((i) => i.kind)).toEqual(["keyDown", "keyUp"]);
    expect(view.container.querySelector("[data-screen-control]")).toBeNull();
    expect(view.container.querySelector("[data-screen-take]")).toBeTruthy();
    expect(r.core.calls.filter(c => c.method === "screen.remote.stop")).toHaveLength(0);
  });

  test("a relayed session says so in the protocol's words and shows stills, never a wait for video", async () => {
    const r = rig({ relayed: true, mode: "stills", window: 1 });
    const view = await watching(r);
    expect(view.container.querySelector("[data-relay-notice]")?.textContent).toBe(RELAY_NOTICE);
    expect(view.container.querySelector("[data-screen-view] [data-relay-notice]")).toBeNull();
    expect(view.container.querySelector("[data-screen-waiting]")?.textContent).toContain("first picture");
    await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(1n)])); });
    await sleep(30);
    expect(view.container.querySelector("[data-screen-waiting]")).toBeNull();
    expect(acks(r.written)).toEqual([1n]);
  });

  test("a line that lasts stands beside the buttons and covers none of the picture, also while a brief one lies over its lower edge, until it is over", async () => {
    const r = rig();
    const view = await watching(r);
    const say = async (line: Record<string, unknown>) => { await act(async () => { r.push(frame(5, 0, 0n, utf8.encode(JSON.stringify({ ev: "notice", ...line })))); }); await sleep(); };
    const over = () => view.container.querySelector("[data-screen-view] .cl-screen__notices [data-screen-notice]");
    const beside = () => view.container.querySelector("[data-screen-bar] .cl-screen__numbers [data-screen-notice]");
    await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(1n)])); });
    await sleep(30);
    expect([over(), beside()]).toEqual([null, null]);
    const stop = view.container.querySelector("[data-screen-stop]");
    const locked = "this environment is locked or showing a Windows security prompt; the view comes back when it closes";
    await say({ text: locked });
    expect([over(), beside()?.textContent, beside()?.getAttribute("role")]).toEqual([null, `Studio — ${locked}`, "status"]);
    await say({ text: "that window takes no presses", brief: true });
    expect([over()?.textContent, beside()?.textContent]).toEqual(["Studio — that window takes no presses", `Studio — ${locked}`]);
    await say({ text: "the view is back", brief: true, over: true });
    expect([over()?.textContent, beside()]).toEqual(["Studio — the view is back", null]);
    expect(view.container.querySelector("[data-screen-stop]")).toBe(stop);
  });

  test("that the screen is locked is said beside the buttons and covers nothing of it, where its password field may be; picture and buttons stay", async () => {
    const r = rig();
    const view = await watching(r);
    const box = view.container.querySelector("[data-screen-view]")!, bar = view.container.querySelector("[data-screen-bar]")!;
    const canvas = box.querySelector("canvas");
    const stop = view.container.querySelector("[data-screen-stop]");
    await act(async () => { r.push(new Uint8Array([...stillsConfig(), ...still(1n)])); });
    await sleep(30);
    for (const locked of [true, false]) {
      await act(async () => { r.push(frame(5, 0, 0n, utf8.encode(JSON.stringify({ ev: "stats", path: "direct", fps: 1, kbps: 1, maxKbps: 1, locked })))); });
      await sleep();
      expect(bar.querySelector("[data-screen-session]")?.getAttribute("data-screen-session")).toBe(locked ? "locked" : undefined);
      expect(box.querySelector("[data-screen-session]")).toBeNull();
      expect(bar.firstElementChild?.className).toBe("cl-screen__numbers");
      expect(view.container.querySelector("[data-screen-view] canvas")).toBe(canvas);
      expect(view.container.querySelector("[data-screen-bar] [data-screen-stop]")).toBe(stop);
    }
  });

  test("a session the environment refuses says why, and Try again asks once more", async () => {
    const r = rig();
    r.core.call = async (method: string) => { if (method === "screen.remote.watch") throw new Error("Studio is offline"); return { displays: [DISPLAY] }; };
    const view = await watching(r);
    expect(view.container.querySelector("[data-screen-said]")?.textContent).toBe("Studio's screen couldn't be watched. Studio is offline");
    expect(view.container.querySelector("[data-screen-view]")).toBeNull();
    r.core.call = async () => ({ session: "sr_1", viewer: "tok", window: 2, only: DISPLAY });
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-again]")!); });
    await sleep(30);
    expect(view.container.querySelector("[data-screen-said]")).toBeNull();
    expect(view.container.querySelector("[data-screen-view]")).not.toBeNull();
  });

  test("the focus leaving lets go of a button held", async () => {
    const r = rig();
    const view = await watching(r);
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-take]")!); });
    await sleep();
    expect(r.core.calls.filter(c => c.method === "screen.remote.watch")).toHaveLength(1);
    const box = view.container.querySelector("[data-screen-view]") as HTMLElement;
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(box, { clientX: 100, clientY: 50, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.blur(view.container.querySelector("[data-screen-keys]")!); });
    await sleep();
    expect(inputs(r.written).map((i) => i.kind)).toEqual(["down", "up"]);
  });

  test("a pointer taken away (cancelled) lets go of a button held", async () => {
    const r = rig();
    const view = await watching(r);
    await act(async () => { fireEvent.click(view.container.querySelector("[data-screen-take]")!); });
    await sleep();
    expect(r.core.calls.filter(c => c.method === "screen.remote.watch")).toHaveLength(1);
    const box = view.container.querySelector("[data-screen-view]") as HTMLElement;
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(box, { clientX: 100, clientY: 50, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.pointerCancel(box, { pointerId: 1 }); });
    await sleep();
    expect(inputs(r.written).map((i) => i.kind)).toEqual(["down", "up"]);
  });

  test("Stop watching ends the session on the engine, and the panel going ends its streams, which ends it there", async () => {
    const a = rig();
    const va = await watching(a);
    await act(async () => { fireEvent.click(va.container.querySelector("[data-screen-stop]")!); });
    await sleep(30);
    expect(a.stops()).toHaveLength(1);
    expect(va.container.querySelector("[data-screen-picker]")).not.toBeNull();
    cleanup();
    // The panel going: its two streams end, which ends the session on the engine whether or not the part's own call to stop it is still let through
    // (a released part's calls are not).
    const b = rig();
    await watching(b);
    cleanup();
    await sleep(30);
    expect(b.ended).toEqual({ writer: true, reader: true });
  });
});
