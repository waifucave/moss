import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserPanel } from "../client/BrowserPanel";
import { chromeMajor, deviceUserAgent } from "../client/device";
import { deviceMetadata } from "../client/presenting";
import { fakeBrowser, type FakeBrowser } from "../gallery/fake-api";
import { tabView } from "../gallery/fixtures";
import { installResizeObserver, resize } from "./resize";

beforeEach(installResizeObserver);
afterEach(cleanup);

const sleep = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const flush = () => sleep(0);
const settle = () => sleep(150);

const A = tabView("a", { title: "Docs preview", url: "http://localhost:4321/docs/" });
const B = tabView("b", { title: "Plugin index", url: "https://plugins.moss.dev/" });

async function mount(api: FakeBrowser) {
  const runtime = runtimeWith({ api: () => ({ browser: api }) });
  const view = render(
    <TestLayer runtime={runtime}>
      <BrowserPanel props={{ app: "browser", bot: "alpha" }} />
    </TestLayer>,
  );
  await flush();
  await resize(900, 1000);
  await flush();
  return view;
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const choose = async (name: string) => {
  if (screen.queryByRole("group", { name: "Device" }) === null) await act(async () => void fireEvent.click(button("Device")));
  await act(async () => void fireEvent.click(button(name)));
  await flush();
  // The measured element changed: the real observer reports the new size, and the tab goes back in the view at it.
  await resize(900, 1000);
  await flush();
};
const clickTab = async (name: string) => {
  await act(async () => void fireEvent.click(screen.getByRole("tab", { name })));
  await flush();
  await resize(900, 1000);
  await settle();
};
/** The Emulation calls so far, as [tab, method, params]. */
const emu = (api: FakeBrowser) => api.of("cdp").filter((c) => String(c[1]).startsWith("Emulation.")) as [string, string, Record<string, unknown>][];
const methods = (calls: [string, string, unknown][]) => calls.map((c) => c[1]);

const THREE = ["Emulation.setTouchEmulationEnabled", "Emulation.setEmitTouchEventsForMouse", "Emulation.setUserAgentOverride"];

describe("the user agent", () => {
  test("a phone carries the Mobile token and the Chrome major of the panel's own user agent; a tablet does not", () => {
    const own = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36";
    expect(chromeMajor(own)).toBe("151");
    expect(deviceUserAgent("phone", own)).toBe("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Mobile Safari/537.36");
    expect(deviceUserAgent("tablet", own)).toBe("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36");
  });

  test("without a Chrome version of its own, a fixed recent major is used", () => {
    expect(chromeMajor("something else")).toBe("140");
  });
});

describe("the device preview on the tab shown here", () => {
  test("Fit sends nothing, from the start", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(emu(api)).toEqual([]);
  });

  test("Phone sends touch, mouse as touch and the phone user agent, in that order, on the shown tab", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    const calls = emu(api);
    expect(methods(calls)).toEqual(THREE);
    expect(calls.every((c) => c[0] === "a")).toBe(true);
    expect(calls[0]![2]).toEqual({ enabled: true, maxTouchPoints: 5 });
    expect(calls[1]![2]).toEqual({ enabled: true, configuration: "mobile" });
    const ua = String(calls[2]![2].userAgent);
    expect(ua).toContain("Mobile");
    expect(ua).toMatch(/Chrome\/\d+\.0\.0\.0/);
  });

  test("Tablet sends a user agent without Mobile; going from Phone to Tablet sends it again", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    await choose("Tablet");
    const calls = emu(api);
    expect(methods(calls)).toEqual([...THREE, ...THREE]);
    expect(String(calls[2]![2].userAgent)).toContain("Mobile");
    expect(String(calls[5]![2].userAgent)).not.toContain("Mobile");
  });

  test("the phone's user agent override carries client hints for an Android phone: mobile", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    const meta = emu(api)[2]![2].userAgentMetadata as Record<string, unknown>;
    expect(meta).toMatchObject({ platform: "Android", platformVersion: "14.0.0", architecture: "", model: "", mobile: true });
    expect((meta.brands as { brand: string }[]).map((b) => b.brand)).toContain("Chromium");
    expect(String(meta.fullVersion)).toMatch(/^\d+\.0\.0\.0$/);
    expect((meta.fullVersionList as unknown[]).length).toBe((meta.brands as unknown[]).length);
  });

  test("the tablet's client hints are Android and not mobile, as an Android tablet's Chrome sends", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Tablet");
    const meta = emu(api)[2]![2].userAgentMetadata as Record<string, unknown>;
    expect(meta).toMatchObject({ platform: "Android", mobile: false });
  });

  test("the panel's own brands are used when it has them", () => {
    const own = { userAgent: "Chrome/151.0.0.0", brands: [{ brand: "Chromium", version: "151" }, { brand: "Acme", version: "9" }] };
    const meta = deviceMetadata("phone", own) as { brands: unknown; fullVersionList: unknown };
    expect(meta.brands).toEqual(own.brands);
    expect(meta.fullVersionList).toEqual([{ brand: "Chromium", version: "151.0.0.0" }, { brand: "Acme", version: "9.0.0.0" }]);
  });

  test("Rotate sends nothing", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    const before = emu(api).length;
    await act(async () => void fireEvent.click(button("Device")));
    await act(async () => void fireEvent.click(button("Rotate")));
    await settle();
    expect(emu(api)).toHaveLength(before);
  });

  test("going back to Fit moves the tab in the view, so the app takes the preview off and the panel sends nothing to a tab on its way out", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    await choose("Fit");
    expect(methods(emu(api))).toEqual(THREE);
    await choose("Phone");
    expect(methods(emu(api))).toEqual([...THREE, ...THREE]);
  });

  test("a tab not shown here gets no call, and gets the three once it is shown", async () => {
    const api = fakeBrowser([A], { shows: false });
    let go = false;
    const realShow = api.show.bind(api);
    api.show = async (id, view, viewport) => {
      const tab = await realShow(id, view, viewport);
      return go ? { ...tab, place: "shown" } : tab;
    };
    await mount(api);
    await choose("Phone");
    await resize(900, 900);
    await settle();
    expect(emu(api)).toEqual([]);
    go = true;
    await resize(900, 700);
    await settle();
    expect(methods(emu(api))).toEqual(THREE);
  });

  test("the tab's own change says it is shown before the browser answered: the three wait for the answer", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    const realShow = api.show.bind(api);
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    api.show = async (id, view, viewport) => {
      const tab = await realShow(id, view, viewport);
      api.emit({ ...A, place: "shown" });
      await held;
      return tab;
    };
    await choose("Phone");
    await settle();
    expect(emu(api)).toEqual([]);
    answer();
    await settle();
    expect(methods(emu(api))).toEqual(THREE);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("leaving the view and coming back sends the three again, and leaving sends nothing", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await choose("Phone");
    await act(async () => void api.emit({ ...A, place: "headless" }));
    await flush();
    expect(emu(api)).toHaveLength(3);
    await act(async () => void api.emit({ ...A, place: "shown" }));
    await flush();
    expect(methods(emu(api))).toEqual([...THREE, ...THREE]);
  });

  test("a second tab left on Fit gets nothing, and going back to the phone tab sends again", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    await choose("Phone");
    await clickTab("Plugin index");
    expect(emu(api).filter((c) => c[0] === "b")).toEqual([]);
    expect(emu(api)).toHaveLength(3);
    await clickTab("Docs preview");
    expect(methods(emu(api))).toEqual([...THREE, ...THREE]);
    expect(emu(api).slice(3).every((c) => c[0] === "a")).toBe(true);
  });

  test("a switch while the calls are in flight sends nothing more and shows no error", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    // Hold the first call of the three until the person has moved to another tab.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const realCdp = api.cdp.bind(api);
    let first = true;
    api.cdp = (async (id: string, method: string, params?: Record<string, unknown>) => {
      if (first && method.startsWith("Emulation.")) {
        first = false;
        await held;
      }
      return realCdp(id, method, params);
    }) as typeof api.cdp;
    await choose("Phone");
    expect(emu(api)).toHaveLength(0);
    await clickTab("Plugin index");
    release();
    await settle();
    expect(methods(emu(api))).toEqual(THREE.slice(0, 1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a refused call says so on the panel's error line, keeps the frame, and is not retried", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    api.failNext("cdp:Emulation.setEmitTouchEventsForMouse", "not allowed here");
    await choose("Phone");
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't set the device preview. not allowed here");
    expect(document.querySelector(".cl-browser__frame")).not.toBeNull();
    expect(methods(emu(api))).toEqual(THREE.slice(0, 2));
    await settle();
    expect(emu(api)).toHaveLength(2);
  });
});
