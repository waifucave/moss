// MOSS's Settings card for MOSS Screen's two macOS grants: the state in a line, Allow… asks once and only on a press, and nothing is drawn
// where the engine has no answer. Opening the card only reads.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import type { MossBridge, ScreenGrantsRow } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { ScreenCard, screenDetailLine, screenStateLine, SCREEN_LINE_WAYLAND_ASK, SCREEN_LINE_WAYLAND_ALLOWED, SCREEN_LINE_WAYLAND_WATCH_ONLY } = await import("../src/window/settings/ScreenCard");

const settle = async (ms = 20): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

async function card(first: ScreenGrantsRow | { waiting: true }, afterAsk?: ScreenGrantsRow) {
  const calls: string[] = [];
  (window as unknown as { moss: Partial<MossBridge> }).moss = {
    screenGrants: async () => { calls.push("read"); return { ...first }; },
    askScreenGrants: async (byHand?: boolean) => { calls.push(byHand === true ? "show" : "ask"); return afterAsk ?? first; },
  };
  const r = render(h(ScreenCard));
  await settle();
  return { r, calls };
}

describe("MOSS's Screen card", () => {
  test("returning from System Settings refreshes without asking twice", async () => {
    const grants = { available: true, screenRecording: false, accessibility: false };
    const c = await card(grants);
    await act(async () => { fireEvent.click(c.r.container.querySelector("[data-screen-button]")!); });
    expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe("Switch on MOSS Screen in System Settings, under Screen Recording.");
    expect(c.r.container.querySelector("[data-screen-hint]")?.textContent).toContain("Not in the list?");
    await act(async () => { fireEvent.click(c.r.container.querySelector("[data-screen-show]")!); });
    grants.screenRecording = grants.accessibility = true;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe("Allowed");
    expect(c.calls).toEqual(["read", "ask", "show", "read"]);
    c.r.unmount();
  });

  test("the state line says what is off, in plain words", () => {
    expect(screenStateLine({ available: true, screenRecording: true, accessibility: true })).toBe("Allowed");
    expect(screenStateLine({ available: true, screenRecording: false, accessibility: false })).toBe("Screen Recording is off");
    expect(screenStateLine({ available: true, screenRecording: true, accessibility: false })).toBe("Accessibility is off: viewing works, control doesn't");
    expect(screenStateLine({ available: false, reason: "screen control isn't on Windows yet", screenRecording: false, accessibility: false })).toBe("Not available on this environment yet: screen control isn't on Windows yet");
  });

  test("opening it only reads; Allow… asks once, and the line then says what macOS has given", async () => {
    const c = await card({ available: true, screenRecording: false, accessibility: false }, { available: true, screenRecording: true, accessibility: false });
    expect(c.calls).toEqual(["read"]);
    expect(c.r.container.querySelector(".cl-settings__label")?.textContent).toBe("Screen viewing");
    expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe("Screen Recording is off");
    await act(async () => { (c.r.container.querySelector("[data-screen-button]") as HTMLButtonElement).click(); await new Promise((res) => setTimeout(res, 10)); });
    expect(c.calls.filter((x) => x === "ask")).toEqual(["ask"]);
    expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe("Accessibility is off: viewing works, control doesn't");
    expect((c.r.container.querySelector("[data-screen-button]") as HTMLButtonElement).textContent).toBe("Allow…");
    c.r.unmount();
  });

  test("what the card is for is behind the question mark beside its title, never a line under it", async () => {
    const g = { available: true, screenRecording: false, accessibility: false };
    const c = await card(g);
    expect(c.r.container.querySelector(".ma2-note")).toBeNull();
    expect(c.r.container.textContent).not.toContain("watch and control");
    const mark = c.r.container.querySelector(".cl-settings__label [data-help-mark]")!;
    fireEvent.mouseEnter(mark);
    expect(c.r.container.querySelector("[data-help-text]")?.textContent).toBe(screenDetailLine(g));
    c.r.unmount();
  });

  test("when everything is allowed, or this environment has no helper, there is no button", async () => {
    const all = await card({ available: true, screenRecording: true, accessibility: true });
    expect(all.r.container.querySelector("[data-screen-state]")?.textContent).toBe("Allowed");
    expect(all.r.container.querySelector("[data-screen-button]")).toBeNull();
    all.r.unmount();
    const none = await card({ available: false, reason: "screen control isn't on Linux yet", screenRecording: false, accessibility: false });
    expect(none.r.container.querySelector("[data-screen-button]")).toBeNull();
    expect(none.calls).toEqual(["read"]);
    none.r.unmount();
  });

  test("Windows, Linux X11, and Linux Wayland once allowed: the title stays, one plain line each, no macOS words, no button", async () => {
    const cases: [ScreenGrantsRow, string][] = [
      [{ available: true, screenRecording: true, accessibility: true, os: "windows" }, "Nothing to allow on Windows. Administrator windows and Windows' own security screens can be watched but not controlled."],
      [{ available: true, screenRecording: true, accessibility: true, os: "linux", session: "x11" }, "Nothing to allow: this desktop needs no permission."],
      [{ available: true, screenRecording: true, accessibility: true, os: "linux", session: "wayland" }, "Allowed: this desktop kept your choice."],
      [{ available: true, screenRecording: true, accessibility: false, os: "linux", session: "wayland" }, "Watching is allowed. Control isn't offered on this desktop."],
      [{ available: false, reason: "no one is signed in to a desktop on this environment", screenRecording: false, accessibility: false, os: "linux", session: "wayland" }, "Not available on this environment yet: no one is signed in to a desktop on this environment"],
    ];
    for (const [row, line] of cases) {
      const c = await card(row);
      expect(c.r.container.querySelector(".cl-settings__label")?.textContent).toBe("Screen viewing");
      expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe(line);
      expect(c.r.container.textContent).not.toContain("macOS");
      expect(c.r.container.querySelector("[data-screen-button]")).toBeNull();
      c.r.unmount();
    }
  });

  test("Linux Wayland before the desktop kept a choice: a plain line and Allow…, which asks the engine only on the press", async () => {
    const c = await card({ available: true, screenRecording: false, accessibility: false, os: "linux", session: "wayland" });
    expect(c.r.container.querySelector("[data-screen-state]")?.textContent).toBe("This desktop asks someone at this environment before it can be watched. Allow… asks now, so a later watch from your phone needs no one here.");
    expect(c.r.container.textContent).not.toContain("macOS");
    expect(c.r.container.querySelector("[data-screen-button]")).not.toBeNull();
    expect(c.calls).toEqual(["read"]);
    c.r.unmount();
  });

  test("an engine without the call shows nothing", async () => {
    const waiting = await card({ waiting: true });
    expect(waiting.r.container.querySelector("[data-settings=screen]")).toBeNull();
    waiting.r.unmount();
  });
});

describe("the Wayland lines", () => {
  test("each is at most 200 UTF-16 units (a phone drops a longer one)", () => {
    for (const line of [SCREEN_LINE_WAYLAND_ASK, SCREEN_LINE_WAYLAND_ALLOWED, SCREEN_LINE_WAYLAND_WATCH_ONLY]) {
      expect(line.length).toBeGreaterThan(0);
      expect(line.length).toBeLessThanOrEqual(200);
    }
  });
});
