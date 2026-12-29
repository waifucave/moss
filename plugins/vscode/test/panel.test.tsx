// The panel: the frame on the page the host half answers, the line for a session on another computer, a Reload bar when
// the engine started the server again, the beat while it is open and the release when it closes. A fake plugin API; no
// server, no editor, no network.
import { bridgeCalls, emitLayerMessage, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EditorPanel } from "../client";
import { BEAT_MS, DIRTY_MS, elsewhereLine, RESTARTED_EVENT, type OpenAnswer } from "../shared/protocol";

afterEach(cleanup);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));

const dirtyNow = { value: false };
function fakes(answer: OpenAnswer | (() => OpenAnswer | Promise<OpenAnswer>), session: { computer: string; root: string } = { computer: "Mac", root: "home/Mac/proj" }) {
  const calls: { name: string; args: any }[] = [];
  const listeners = new Map<string, (d: unknown) => void>();
  const api = {
    sessions: { get: async (id: string) => ({ id, ...session }) },
    host: {
      call: async (name: string, args: any) => {
        calls.push({ name, args });
        if (name === "open" || name === "beat") return typeof answer === "function" ? answer() : answer;
        if (name === "dirty") return { dirty: dirtyNow.value, count: dirtyNow.value ? 1 : 0 };
        return true;
      },
      on: (event: string, l: (d: unknown) => void) => { listeners.set(event, l); return () => void listeners.delete(event); },
    },
  };
  return { api, calls, emit: (event: string, data: unknown) => act(async () => void listeners.get(event)?.(data)), listening: () => [...listeners.keys()] };
}

function mount(f: ReturnType<typeof fakes>) {
  const runtime = runtimeWith({ api: () => f.api as never });
  return render(<TestLayer runtime={runtime}><EditorPanel props={{ session: "s1" }} /></TestLayer>);
}

const READY = { kind: "ready", server: "http://127.0.0.1:43111", src: "http://127.0.0.1:43111/?tkn=abc&folder=%2FUsers%2Fme%2Fproj", page: "http://127.0.0.1:43111/?folder=%2FUsers%2Fme%2Fproj" } satisfies OpenAnswer;
/** The token's load, out of sight, ends (the app can't follow the server's redirect: a load event all the same); then the page is framed. */
const primed = () => act(async () => {
  const p = document.querySelector('iframe[data-vscode="prime"]');
  if (p !== null) fireEvent.load(p);
  await new Promise((r) => setTimeout(r, 5));
});

describe("the MOSS Editor panel", () => {
  test("it asks the host half to open with the session's computer and folder, and frames the page it is given", async () => {
    const f = fakes(READY);
    mount(f);
    expect(screen.getByRole("status").textContent).toContain("Opening MOSS Editor");
    await flush();
    const open = f.calls.find((c) => c.name === "open")!;
    expect(open.args).toMatchObject({ computer: "Mac", root: "home/Mac/proj" });
    expect(typeof open.args.lease).toBe("string");
    // First the address with the token, out of sight; the page is framed once that has loaded, and carries no token.
    expect(document.querySelector('iframe[data-vscode="prime"]')!.getAttribute("src")).toBe(READY.src);
    expect(document.querySelector('iframe[data-vscode="frame"]')).toBeNull();
    await primed();
    expect(document.querySelector('iframe[data-vscode="prime"]')).toBeNull();
    const frame = document.querySelector('iframe[data-vscode="frame"]') as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe(READY.page);
    expect(frame.getAttribute("src")).not.toContain("tkn");
    expect(screen.queryByText("Reload")).toBeNull();
  });

  test("unsaved work in the editor holds the window awake while there is any, and lets go once it is saved", async () => {
    const seen = () => bridgeCalls("holdAwake").map((c) => c.args[0]);
    const before = seen().length;
    dirtyNow.value = true;
    const f = fakes(READY);
    const realSet = globalThis.setInterval;
    const timers: { fn: () => void; ms: number }[] = [];
    (globalThis as { setInterval: unknown }).setInterval = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }) as unknown as typeof setInterval;
    try {
      const view = mount(f);
      await flush();
      const ask = timers.find((t) => t.ms === DIRTY_MS)!;
      expect(ask).toBeDefined();
      ask.fn();
      await flush();
      // Asked for this panel's folder, and the hold is one whose work survives a quit: nothing is asked before a close.
      expect(f.calls.find((c) => c.name === "dirty")!.args).toMatchObject({ computer: "Mac", root: "home/Mac/proj" });
      expect(bridgeCalls("holdAwake").slice(before).map((c) => c.args)).toEqual([[true, { survivesQuit: true }]]);
      expect(seen().slice(before)).toEqual([true]);
      dirtyNow.value = false;
      ask.fn();
      await flush();
      expect(seen().slice(before)).toEqual([true, false]);
      dirtyNow.value = true;
      ask.fn();
      await flush();
      expect(seen().slice(before)).toEqual([true, false, true]);
      view.unmount();
    } finally {
      (globalThis as { setInterval: unknown }).setInterval = realSet;
      dirtyNow.value = false;
    }
  });

  test("the hold doesn't blink: it stands through a reload, a new page and a failed read, and goes only when a read says clean", async () => {
    const seen = () => bridgeCalls("holdAwake").map((c) => c.args[0]);
    let answer: OpenAnswer = READY;
    const f = fakes(() => answer);
    const realCall = f.api.host.call;
    let failing = false;
    f.api.host.call = async (name: string, args: any) => {
      if (name === "dirty" && failing) throw new Error("the host half is starting again");
      return realCall(name, args);
    };
    dirtyNow.value = true;
    const realSet = globalThis.setInterval;
    const timers: { fn: () => void; ms: number }[] = [];
    (globalThis as { setInterval: unknown }).setInterval = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }) as unknown as typeof setInterval;
    try {
      const view = mount(f);
      // The layer's log is this test's from the mount on.
      const before = seen().length;
      await flush();
      const ask = () => act(async () => { for (const t of timers.filter((x) => x.ms === DIRTY_MS)) t.fn(); await new Promise((r) => setTimeout(r, 5)); });
      await ask();
      expect(seen().slice(before)).toEqual([true]);
      // The server was started again: a new page, the frame made anew.
      answer = { ...READY, src: `${READY.src}&n=2`, page: `${READY.page}&n=2` };
      await act(async () => { for (const t of timers.filter((x) => x.ms === BEAT_MS)) t.fn(); await new Promise((r) => setTimeout(r, 5)); });
      await ask();
      // Reads that fail meanwhile change nothing.
      failing = true;
      await ask();
      await ask();
      expect(seen().slice(before)).toEqual([true]);
      // A read that says clean lets it go.
      failing = false;
      dirtyNow.value = false;
      await ask();
      expect(seen().slice(before)).toEqual([true, false]);
      view.unmount();
    } finally {
      (globalThis as { setInterval: unknown }).setInterval = realSet;
      dirtyNow.value = false;
    }
  });

  test("a shown editor with nothing unsaved holds nothing", async () => {
    const f = fakes(READY);
    const view = mount(f);
    await flush();
    await primed();
    expect(document.querySelector("iframe")).not.toBeNull();
    const before = bridgeCalls("holdAwake").length;
    view.unmount();
    expect(bridgeCalls("holdAwake").length).toBe(before);
  });

  test("a session on another environment shows the line and no frame", async () => {
    const f = fakes({ kind: "elsewhere", computer: "Studio PC" }, { computer: "Studio PC", root: "home/Studio PC/proj" });
    mount(f);
    await flush();
    expect(screen.getByRole("status").textContent).toBe("MOSS Editor runs in the same environment as the session. Open it on Studio PC");
    expect(screen.getByRole("status").textContent).toBe(elsewhereLine("Studio PC"));
    expect(document.querySelector("iframe")).toBeNull();
    // Nothing beats for a panel that has no server.
    expect(f.calls.map((c) => c.name)).toEqual(["open"]);
  });

  test("the engine starting the server again shows a Reload bar; Reload asks again and makes a new frame", async () => {
    let n = 0;
    const f = fakes(() => ({ ...READY, src: `${READY.src}&n=${++n}` }));
    mount(f);
    await flush();
    await primed();
    expect(f.listening()).toEqual([RESTARTED_EVENT]);
    const first = document.querySelector("iframe") as HTMLIFrameElement;
    await f.emit(RESTARTED_EVENT, { name: "editor-darwin-arm64", url: "http://127.0.0.1:43111" });
    expect(screen.getByText("The editor's server was restarted.")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByText("Reload")));
    await flush();
    expect(f.calls.filter((c) => c.name === "open")).toHaveLength(2);
    expect(screen.queryByText("Reload")).toBeNull();
    expect(document.querySelector('iframe[data-vscode="prime"]')!.getAttribute("src")).toContain("n=2");
    await primed();
    const second = document.querySelector("iframe") as HTMLIFrameElement;
    expect(second).not.toBe(first);
  });

  test("a system with no build and a failed start each say so; Try again asks once more", async () => {
    const f1 = fakes({ kind: "unsupported", system: "darwin-x64" });
    mount(f1);
    await flush();
    expect(screen.getByRole("status").textContent).toContain("no build for this environment's system (darwin-x64)");
    cleanup();
    let tries = 0;
    const f2 = fakes(() => (++tries === 1 ? { kind: "failed", message: "it did not start" } : READY));
    mount(f2);
    await flush();
    expect(screen.getByText("it did not start")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByText("Try again")));
    await flush();
    await primed();
    expect(document.querySelector("iframe")).not.toBeNull();
  });

  test("a beat that finds the server on a new page makes the frame anew on it, and one that finds the same page leaves the frame alone", async () => {
    let page = "a";
    const f = fakes(() => ({ ...READY, src: `${READY.src}&page=${page}` }));
    const realSet = globalThis.setInterval;
    const timers: { fn: () => void; ms: number }[] = [];
    (globalThis as { setInterval: unknown }).setInterval = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }) as unknown as typeof setInterval;
    try {
      mount(f);
      await flush();
      await primed();
      const first = document.querySelector("iframe") as HTMLIFrameElement;
      const beat = () => act(async () => { timers.filter((t) => t.ms === BEAT_MS).at(-1)!.fn(); await new Promise((r) => setTimeout(r, 5)); });
      await beat();
      expect(document.querySelector("iframe")).toBe(first);
      expect(f.calls.filter((c) => c.name === "open")).toHaveLength(1);
      expect(f.calls.find((c) => c.name === "beat")!.args).toMatchObject({ computer: "Mac", root: "home/Mac/proj" });
      page = "b";
      await beat();
      expect(document.querySelector('iframe[data-vscode="prime"]')!.getAttribute("src")).toContain("page=b");
      await primed();
      const second = document.querySelector("iframe") as HTMLIFrameElement;
      expect(second).not.toBe(first);
      expect(f.calls.filter((c) => c.name === "open")).toHaveLength(1);
    } finally {
      (globalThis as { setInterval: unknown }).setInterval = realSet;
    }
  });

  test("an appearance change during startup reaches the editor with both icon themes", async () => {
    let ready!: (answer: OpenAnswer) => void;
    const opening = new Promise<OpenAnswer>(resolve => { ready = resolve; });
    const f = fakes(() => opening);
    const runtime = runtimeWith({ api: () => f.api as never, tokens: () => ({ appearance: "dark" }) });
    render(<TestLayer runtime={runtime}><EditorPanel props={{ session: "s1" }} /></TestLayer>);
    await flush();
    expect(f.calls.find(c => c.name === "open")?.args.look["workbench.colorTheme"]).toBe("Default Dark Modern");
    const part = document.documentElement.getAttribute("data-moss-part")!;
    await act(async () => { emitLayerMessage({ type: "tokens", tokens: { [part]: { appearance: "light" } } }); });
    expect(f.calls.some(c => c.name === "look")).toBe(false);
    await act(async () => { ready(READY); await opening; });
    await flush();
    const updates = f.calls.filter(c => c.name === "look");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.args.settings).toMatchObject({
      "workbench.colorTheme": "Default Light Modern",
      "workbench.productIconTheme": "moss-controls",
      "workbench.iconTheme": "moss-files",
    });
  });

  test("the visible editor receives the latest icon palette when its own page loads", async () => {
    const f = fakes(READY);
    mount(f);
    await flush();
    await primed();
    const page = document.querySelector('iframe[data-vscode="frame"]')!;
    const part = document.documentElement.getAttribute("data-moss-part")!;
    const change = (appearance: string) => act(async () => {
      emitLayerMessage({ type: "tokens", tokens: { [part]: { appearance } } });
    });
    await change("dark");
    expect(f.calls.filter(c => c.name === "look")).toHaveLength(0);
    await act(async () => { fireEvent.load(page); });
    expect(f.calls.filter(c => c.name === "look").map(c => c.args.settings["workbench.colorTheme"]))
      .toEqual(["Default Dark Modern"]);
    await change("light");
    expect(f.calls.filter(c => c.name === "look").map(c => c.args.settings["workbench.colorTheme"]))
      .toEqual(["Default Dark Modern", "Default Light Modern"]);
    expect(document.querySelector('iframe[data-vscode="frame"]')).toBe(page);
  });

  test("in a narrow panel the look it opens with folds the editor's bars whole; measured wide, it keeps them", async () => {
    const f = fakes(READY);
    const realWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return 460; } });
    try {
      mount(f);
      await flush();
      const open = f.calls.find((c) => c.name === "open")!;
      expect(open.args.look).toMatchObject({ "workbench.primarySideBar.defaultVisibility": "hidden", "breadcrumbs.enabled": false });
    } finally {
      if (realWidth !== undefined) Object.defineProperty(HTMLElement.prototype, "clientWidth", realWidth);
      else delete (HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
    }
    // Measured wide (here: not measured at all, as above): no fold in the look it opens with.
    const f2 = fakes(READY);
    mount(f2);
    await flush();
    const open2 = f2.calls.find((c) => c.name === "open")!;
    expect(open2.args.look["workbench.primarySideBar.defaultVisibility"]).toBeUndefined();
    expect(open2.args.look["breadcrumbs.enabled"]).toBeUndefined();
  });

  test("while it shows the editor it beats with its lease, and when it closes it releases that lease", async () => {
    const f = fakes(READY);
    const realSet = globalThis.setInterval;
    const timers: { fn: () => void; ms: number }[] = [];
    (globalThis as { setInterval: unknown }).setInterval = ((fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; }) as unknown as typeof setInterval;
    try {
      const view = mount(f);
      await flush();
      const lease = f.calls.find((c) => c.name === "open")!.args.lease;
      const beat = timers.find((t) => t.ms === BEAT_MS);
      expect(beat).toBeDefined();
      beat!.fn();
      expect(f.calls.filter((c) => c.name === "beat")).toEqual([{ name: "beat", args: { lease, computer: "Mac", root: "home/Mac/proj" } }]);
      view.unmount();
      await flush();
      expect(f.calls.filter((c) => c.name === "release")).toEqual([{ name: "release", args: { lease } }]);
    } finally {
      (globalThis as { setInterval: unknown }).setInterval = realSet;
    }
  });
});
