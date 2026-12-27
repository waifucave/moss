// Another computer's screen in MOSS's side panel, the window's half, under happy-dom with a fake port (no engine, no main process, no window drawn):
// the displays are listed, a press starts the session, the downlink's frames reach the viewer and are acknowledged to main as consumed, the
// viewer's acks and the person's input go to the uplink, a relayed session says so and shows stills, the focus leaving lets go of what is held, and
// closing the panel ends the session.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { RELAY_NOTICE } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { SCREEN_RELAY_NOTICE } from "@waifucave/moss-protocol";
import type { RemoteDisplay, RemoteScreenPort, RemoteWatch } from "@waifucave/moss-plugin-sdk/screen-viewer";
import type { BotRow } from "../src/shared/view";
import type { PanelTabs } from "../../../plugins/moss/plugins/shell/client/panel-tabs";

/** The frames of one send, cut by their own lengths (what gathers during a send goes together in the next). */
const framesOf = (b: Uint8Array): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let at = 0; at < b.length;) { const end = at + 16 + new DataView(b.buffer, b.byteOffset + at, 16).getUint32(12); out.push(b.slice(at, end)); at = end; }
  return out;
};

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, fireEvent, cleanup } = await import("@testing-library/react");
const { createElement: h, Fragment, useCallback, useState } = await import("react");
const { EnvironmentScreen, HostSlot } = await import("../src/window/panel/EnvironmentScreen");
const { SidePanel } = await import("../src/window/panel/SidePanel");
const { remoteScreenPort, startRemoteView } = await import("@waifucave/moss-plugin-sdk/screen-viewer");
afterEach(() => cleanup());

const DISPLAY: RemoteDisplay = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };
const SECOND: RemoteDisplay = { ...DISPLAY, id: 2, main: false, width: 1920, height: 1080 };
const settle = async (ms = 10): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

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

/** A fake port: what the window asked, every frame it wrote, what it consumed, and a way for main to send bytes or end the session. */
function fakePort(opts: { displays?: RemoteDisplay[]; watch?: RemoteWatch; reason?: string } = {}) {
  const calls: string[] = [];
  const written: Uint8Array[] = [];
  const consumed: number[] = [];
  const data = new Set<(s: string, b: Uint8Array) => void>();
  const end = new Set<(s: string, why: string) => void>();
  const port: RemoteScreenPort = {
    environments: async () => [{ name: "Laptop", state: "online", hasDisplay: true, link: "self" }, { name: "Studio", state: "online", hasDisplay: true }, { name: "Mini", state: "online", hasDisplay: true }, { name: "Office", state: "offline", hasDisplay: true }],
    watch: async (c, d) => {
      calls.push(d === undefined ? `open ${c}` : `watch ${c} ${d}`);
      const all = opts.displays ?? [DISPLAY];
      if (d === undefined && all.length !== 1) return { ok: true, displays: all, ...(opts.reason !== undefined ? { reason: opts.reason } : {}) };
      const w = opts.watch ?? { ok: true, session: "sr_1", window: 2, relayed: false, stills: false };
      return w.ok && d === undefined ? { ...w, only: all[0]! } : w;
    },
    write: async (_s, b) => { written.push(...framesOf(b)); },
    consumed: (_s, n) => { consumed.push(n); },
    stop: async (s) => { calls.push(`stop ${s}`); },
    onData: (fn) => { data.add(fn); return () => data.delete(fn); },
    onEnd: (fn) => { end.add(fn); return () => end.delete(fn); },
  };
  return { port, calls, written, consumed, send: (b: Uint8Array) => { for (const f of [...data]) f("sr_1", b); }, over: (why: string) => { for (const f of [...end]) f("sr_1", why); } };
}

/** Decoders that decode a still at once, so the window's rows need no real image decoding. */
const decoders = { decodeImage: async () => ({ image: {} as CanvasImageSource, width: 960, height: 540, close() {} }) };
const hooks = { decoders, moveEveryMs: 0 };
const acksOf = (written: Uint8Array[]) => written.filter((b) => b[1] === 4).map((b) => new DataView(b.buffer, b.byteOffset).getBigInt64(4));
const inputsOf = (written: Uint8Array[]) => written.filter((b) => b[1] === 6).map((b) => JSON.parse(new TextDecoder().decode(b.slice(16))));

/** The view as the window holds it: in an element of its own, which a slot shows. */
function Held(props: { port?: RemoteScreenPort; pick?: { computer: string; n: number }; hidden?: boolean }) {
  const [host] = useState(() => document.createElement("div"));
  return h(Fragment, null, h(EnvironmentScreen, { host, hooks, ...props }), h(HostSlot, { host }));
}
async function open(fake: ReturnType<typeof fakePort>, display?: number) {
  const r = render(h(Held, { port: fake.port, pick: { computer: "Studio", n: 1 } }));
  await settle();
  if (display !== undefined) {
    await act(async () => { fireEvent.click(r.container.querySelectorAll("[data-display]")[display]!); });
    await settle();
  }
  return r;
}

describe("the side panel's remote screen", () => {
  test("the bridge's port is found when main serves one, and not when it doesn't", () => {
    const f = fakePort();
    expect(remoteScreenPort({ remoteScreen: f.port })).toBe(f.port);
    expect(remoteScreenPort({})).toBeUndefined();
  });

  test("an environment with several displays lists them, and one with none says why", async () => {
    const f = fakePort({ displays: [DISPLAY, SECOND] });
    const r = render(h(Held, { port: f.port, pick: { computer: "Studio", n: 1 } }));
    await settle();
    expect([...r.container.querySelectorAll("[data-display]")].map((e) => e.textContent)).toEqual(["Main display 1440 by 900", "Display 1920 by 1080"]);
    cleanup();
    const none = fakePort({ displays: [], reason: "Studio has no screen helper" });
    const q = render(h(Held, { port: none.port, pick: { computer: "Studio", n: 1 } }));
    await settle();
    expect(q.container.querySelector("[data-screen-said]")?.textContent).toBe("Studio has no screen helper");
  });

  test("a main that serves no port says so, and nothing is asked", async () => {
    const r = render(h(Held, {}));
    await settle();
    expect(r.container.querySelector("[data-screen-note]")?.textContent).toContain("aren't available here");
  });

  test("a press on a display starts the session on it; the downlink's frames are consumed, and each still is acknowledged", async () => {
    const f = fakePort({ displays: [DISPLAY, SECOND] });
    const r = await open(f, 1);
    expect(f.calls).toContain("watch Studio 2");
    expect(r.container.querySelector("[data-screen-view]")).not.toBeNull();
    const bytes = new Uint8Array([...stillsConfig(), ...still(5n)]);
    await act(async () => { f.send(bytes); });
    await settle();
    expect(f.consumed).toEqual([bytes.byteLength]);
    expect(acksOf(f.written)).toEqual([5n]);
    expect(r.container.querySelector("[data-screen-view]")?.getAttribute("data-phase")).toBe("live");
  });

  test("watching sends no input until the person takes over, and a control refusal names the environment", async () => {
    const f = fakePort();
    const r = await open(f);
    const box = r.container.querySelector("[data-screen-view]")!;
    await act(async () => { fireEvent.pointerMove(box, { clientX: 10, clientY: 10 }); });
    expect(inputsOf(f.written)).toEqual([]);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    await settle();
    const text = "Allow Accessibility for MOSS Screen.";
    await act(async () => { f.send(frame(5, 0, 0n, utf8.encode(JSON.stringify({ ev: "notice", text })))); });
    expect(r.container.querySelector("[data-screen-notice]")?.textContent).toBe(`Studio — ${text}`);
  });

  test("a session the environment refuses says why and shows no view", async () => {
    const f = fakePort({ watch: { ok: false, why: "Studio is offline" } });
    const r = await open(f);
    expect(r.container.querySelector("[data-screen-said]")?.textContent).toBe("Studio is offline");
    expect(r.container.querySelector("[data-screen-view]")).toBeNull();
  });

  test("a relayed session says so, in the protocol's words, and shows its stills", async () => {
    expect(RELAY_NOTICE).toBe(SCREEN_RELAY_NOTICE);
    const f = fakePort({ watch: { ok: true, session: "sr_1", window: 1, relayed: true, stills: true } });
    const r = await open(f);
    expect(r.container.querySelector("[data-relay-notice]")?.textContent).toBe(SCREEN_RELAY_NOTICE);
    expect(r.container.querySelector("[data-screen-waiting]")?.textContent).toContain("first picture");
    await act(async () => { f.send(new Uint8Array([...stillsConfig(), ...still(1n)])); });
    await settle();
    expect(acksOf(f.written)).toEqual([1n]);
    expect(r.container.querySelector("[data-screen-waiting]")).toBeNull();
  });

  test("a press, a key and a typed word go to the environment as input in the display's points", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    await settle();
    const view = r.container.querySelector("[data-screen-view]") as HTMLElement;
    view.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 450, right: 720, bottom: 450, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(view, { clientX: 360, clientY: 225, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.pointerUp(view, { clientX: 360, clientY: 225, button: 0, detail: 1, pointerId: 1 }); });
    const keys = r.container.querySelector("[data-screen-keys]") as HTMLTextAreaElement;
    await act(async () => { fireEvent.keyDown(keys, { code: "KeyA", key: "a" }); fireEvent.keyUp(keys, { code: "KeyA", key: "a" }); });
    await settle();
    expect(inputsOf(f.written)).toEqual([
      { kind: "down", button: "left", x: 720, y: 450, clicks: 1 },
      { kind: "up", button: "left", x: 720, y: 450, clicks: 1 },
      { kind: "keyDown", code: 0 },
      { kind: "keyUp", code: 0 },
    ]);
  });

  test("in control the bar says so, and Only watch goes back without ending the session", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    expect(r.container.querySelector("[data-screen-control]")!.textContent).toBe("You're in control");
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-give-back]")!); });
    expect(r.container.querySelector("[data-screen-control]")).toBeNull();
    expect(r.container.querySelector("[data-screen-take]")).toBeTruthy();
    expect(r.container.querySelector("[data-screen-view]")).toBeTruthy();
  });

  test("the focus leaving lets go of a button held", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    await settle();
    const view = r.container.querySelector("[data-screen-view]") as HTMLElement;
    view.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(view, { clientX: 100, clientY: 50, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.blur(r.container.querySelector("[data-screen-keys]")!); });
    await settle();
    expect(inputsOf(f.written).map((i) => i.kind)).toEqual(["down", "up"]);
  });

  test("a pointer taken away (cancelled) lets go of a button held", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    await settle();
    const view = r.container.querySelector("[data-screen-view]") as HTMLElement;
    view.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { fireEvent.pointerDown(view, { clientX: 100, clientY: 50, button: 0, detail: 1, pointerId: 1 }); });
    await act(async () => { fireEvent.pointerCancel(view, { pointerId: 1 }); });
    await settle();
    expect(inputsOf(f.written).map((i) => i.kind)).toEqual(["down", "up"]);
  });

  test("a session that ends on its own says why, and Back returns to the environments", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { f.over("The screen session ended."); });
    await settle();
    expect(r.container.querySelector("[data-screen-ended]")?.textContent).toContain("The screen session ended.");
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-stop]")!); });
    await settle();
    expect(f.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
    expect(r.container.querySelector("[data-screen-picker]")).not.toBeNull();
  });

  test("Stop watching and closing the panel each end the session on the engine, once", async () => {
    const a = fakePort();
    const ra = await open(a);
    await act(async () => { fireEvent.click(ra.container.querySelector("[data-screen-stop]")!); });
    await settle();
    expect(a.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
    cleanup();
    const b = fakePort();
    await open(b);
    cleanup();
    await settle();
    expect(b.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
  });
});

describe("the Screen tab", () => {
  const BOTS = ["juniper", "kite"].map((id) => ({ id, name: id === "kite" ? "Kite" : "Juniper", mood: "idle" }) as unknown as BotRow);
  /** The window's part of it: one tab state and one view for every bot, as `App` holds them. */
  function Window(props: { bot: number; port: RemoteScreenPort; asked?: number; kept: Map<string, PanelTabs> }) {
    const [host] = useState(() => document.createElement("div"));
    const [tab, setTab] = useState({ open: false, front: false });
    const onChange = useCallback((to: { open: boolean; front: boolean }) => setTab((t) => t.open === to.open && t.front === to.front ? t : to), []);
    return h(Fragment, null,
      tab.open ? h(EnvironmentScreen, { host, hooks, port: props.port, hidden: !tab.front }) : null,
      h(SidePanel, { key: BOTS[props.bot]!.id, bot: BOTS[props.bot]!, kept: props.kept, onClose: () => {}, environment: { ...tab, asked: props.asked ?? 0, host, onChange } }));
  }
  const setup = () => {
    (window as unknown as { moss: unknown }).moss = new Proxy({ pictures: async () => [], routines: async () => ({ rows: [], away: [] }) }, { get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : undefined) });
    return { f: fakePort(), kept: new Map<string, PanelTabs>() };
  };
  const tabs = (r: { container: HTMLElement }) => [...r.container.querySelectorAll("[data-panel-tab]")].map((e) => e.getAttribute("data-panel-tab"));

  test("it is opened from +, beside the bot's own screen, with the environments first; the watch goes on when another bot is opened, and ends with the tab", async () => {
    const { f, kept } = setup();
    const r = render(h(Window, { bot: 0, port: f.port, kept }));
    await settle();
    await act(async () => { fireEvent.click(r.container.querySelector(".cl-panel-tabs__new")!); });
    const option = (id: string) => r.container.querySelector(`[data-panel-option="${id}"]`);
    expect([option("screen")?.textContent, option("environment-screen")?.textContent]).toEqual(["Juniper's screen", "Screen"]);
    await act(async () => { fireEvent.click(option("environment-screen")!); });
    await settle();
    expect([...r.container.querySelectorAll("[data-computer]")].map((e) => e.getAttribute("data-computer"))).toEqual(["Studio", "Mini", "Office"]);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-computer=Studio]")!); });
    await settle();
    await act(async () => { f.send(new Uint8Array([...stillsConfig(), ...still(1n)])); });
    await settle();
    const canvas = r.container.querySelector(".cl-screen__canvas");
    expect(canvas).not.toBeNull();
    r.rerender(h(Window, { bot: 1, port: f.port, kept }));
    await settle();
    expect(tabs(r)).toEqual(["screen", "routines", "environment-screen"]);
    expect(r.container.querySelector(".cl-screen__canvas")).toBe(canvas);
    expect(f.calls.filter((c) => c.startsWith("open"))).toEqual(["open Studio"]);
    expect(f.calls.filter((c) => c.startsWith("watch") || c.startsWith("stop"))).toEqual([]);
    await act(async () => { f.send(still(2n)); });
    await settle();
    expect(acksOf(f.written)).toEqual([1n, 2n]);
    await act(async () => { fireEvent.keyDown(r.container.querySelector("aside")!, { key: "w", metaKey: true }); });
    await settle();
    expect(f.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
    r.rerender(h(Window, { bot: 0, port: f.port, kept }));
    await settle();
    expect(tabs(r)).toEqual(["screen", "routines"]);
  });

  test("Watch in Settings brings the tab to the front of an open panel", async () => {
    const { f, kept } = setup();
    const r = render(h(Window, { bot: 0, port: f.port, kept }));
    await settle();
    r.rerender(h(Window, { bot: 0, port: f.port, kept, asked: 1 }));
    await settle();
    expect(kept.get("juniper")?.front).toBe("environment-screen");
    expect(r.container.querySelector("[data-screen-picker]")).not.toBeNull();
  });

  test("asked for another environment, the one watched ends and the other opens; the same one goes on", async () => {
    const f = fakePort();
    const r = await open(f);
    r.rerender(h(Held, { port: f.port, pick: { computer: "Studio", n: 2 } }));
    await settle();
    expect(f.calls.filter((c) => c.startsWith("stop"))).toEqual([]);
    r.rerender(h(Held, { port: f.port, pick: { computer: "Mini", n: 3 } }));
    await settle();
    expect(f.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
    expect(f.calls.at(-1)).toBe("open Mini");
  });

  test("behind another tab nothing is decoded and what is held is let go", async () => {
    const f = fakePort();
    const r = await open(f);
    await act(async () => { fireEvent.click(r.container.querySelector("[data-screen-take]")!); });
    await act(async () => { fireEvent.keyDown(r.container.querySelector("[data-screen-keys]")!, { code: "KeyA", key: "a" }); });
    r.rerender(h(Held, { port: f.port, pick: { computer: "Studio", n: 1 }, hidden: true }));
    await settle();
    expect(inputsOf(f.written).map((i) => i.kind)).toEqual(["keyDown", "keyUp"]);
  });
});

describe("the window's glue", () => {
  test("a session started is stopped once when the view closes, and its streams are let go", async () => {
    const f = fakePort();
    const started = await startRemoteView(f.port, "Studio", DISPLAY, { ...hooks, draw: () => {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    await started.view.close();
    await started.view.close();
    expect(f.calls.filter((c) => c.startsWith("stop"))).toEqual(["stop sr_1"]);
    await act(async () => { f.send(new Uint8Array([1])); });
    expect(f.consumed).toEqual([]);
  });
});

describe("the window's glue, bytes before the answer", () => {
  test("what the engine writes before watch has answered is shown, in order, and acknowledged to main", async () => {
    const f = fakePort();
    const answer = f.port.watch;
    f.port.watch = async (c, d) => {
      f.send(new Uint8Array([...stillsConfig(), ...still(5n).slice(0, 10)]));
      f.send(still(5n).slice(10));
      return answer(c, d);
    };
    const started = await startRemoteView(f.port, "Studio", DISPLAY, { ...hooks, draw: () => {} });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    await settle(30);
    expect(started.view.viewer.state.phase).toBe("live");
    expect(acksOf(f.written)).toEqual([5n]);
    expect(f.consumed.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    await started.view.close();
  });

  test("a session that ended before the answer is reported ended", async () => {
    const f = fakePort();
    const answer = f.port.watch;
    f.port.watch = async (c, d) => { f.over("the environment went away"); return answer(c, d); };
    const started = await startRemoteView(f.port, "Studio", DISPLAY, { ...hooks, draw: () => {} });
    if (!started.ok) throw new Error("not started");
    expect(started.view.viewer.state.phase).toBe("ended");
    await started.view.close();
  });
});

describe("the entry point: Settings' environments", () => {
  test("every other environment has Watch screen, this one does not, and a press names the environment", async () => {
    const { SettingsPage } = await import("../src/window/settings/SettingsPage");
    const settings = { account: { signedIn: false }, signIns: [], computers: [{ name: "Laptop", level: "ask", self: true }, { name: "Studio", level: "ask" }], devices: [] };
    (window as unknown as { moss: unknown }).moss = new Proxy({ settings: async () => settings }, {
      get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : async () => ({ waiting: true })),
    });
    const asked: string[] = [];
    const r = render(h(SettingsPage, { bots: [], section: "levels", onWatchScreen: (c: string) => asked.push(c) }));
    await settle(60);
    const rows = [...r.container.querySelectorAll(".cl-settings__row[data-item]")];
    expect(rows.map((e) => [e.getAttribute("data-item"), e.querySelector("[data-watch-screen]") !== null])).toEqual([["Laptop", false], ["Studio", true]]);
    await act(async () => { fireEvent.click(rows[1]!.querySelector("[data-watch-screen]")!); });
    expect(asked).toEqual(["Studio"]);
    r.unmount();
  });
});
