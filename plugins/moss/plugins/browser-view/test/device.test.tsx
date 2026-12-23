import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserPanel } from "../client/BrowserPanel";
import { BEZEL, deviceViewport, FIT, presetSize } from "../client/device";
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
  return view;
}

const kind = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
/** Opens the device menu if it is closed. */
const menu = async () => {
  if (screen.queryByRole("group", { name: "Device" }) === null) await act(async () => void fireEvent.click(kind("Device")));
};
const pressed = (name: string) => kind(name).getAttribute("aria-pressed");
const frame = () => document.querySelector(".cl-browser__frame") as HTMLElement;
const pick = async (name: string) => {
  await menu();
  await act(async () => void fireEvent.click(kind(name)));
  await flush();
};

describe("the device maths", () => {
  test("a phone and a tablet are their own size, and rotating swaps the sides", () => {
    expect(presetSize({ kind: "phone", rotated: false })).toEqual({ width: 390, height: 844 });
    expect(presetSize({ kind: "phone", rotated: true })).toEqual({ width: 844, height: 390 });
    expect(presetSize({ kind: "tablet", rotated: false })).toEqual({ width: 820, height: 1180 });
    expect(presetSize({ kind: "tablet", rotated: true })).toEqual({ width: 1180, height: 820 });
    expect(presetSize(FIT)).toBeNull();
  });

  test("a stage with room gives the whole device; one that is short cuts each side on its own, past the bezel", () => {
    const phone = { kind: "phone", rotated: false } as const;
    expect(deviceViewport(phone, { width: 1000, height: 1000 })).toEqual({ width: 390, height: 844 });
    expect(deviceViewport(phone, { width: 1000, height: 700 })).toEqual({ width: 390, height: 700 - 2 * BEZEL });
    expect(deviceViewport(phone, { width: 300, height: 1000 })).toEqual({ width: 300 - 2 * BEZEL, height: 844 });
    expect(deviceViewport(phone, { width: 300, height: 500 })).toEqual({ width: 300 - 2 * BEZEL, height: 500 - 2 * BEZEL });
  });

  test("no stage, or no room once the bezel is drawn, gives no size; Fit has none of its own", () => {
    const phone = { kind: "phone", rotated: false } as const;
    expect(deviceViewport(phone, null)).toBeNull();
    expect(deviceViewport(phone, { width: 2 * BEZEL, height: 500 })).toBeNull();
    expect(deviceViewport(FIT, { width: 500, height: 500 })).toBeNull();
  });
});

describe("the device control", () => {
  test("Fit is the default: the page fills the panel, no bezel, rotate off", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(screen.queryByRole("group", { name: "Device" })).toBeNull();
    expect(kind("Device").getAttribute("aria-expanded")).toBe("false");
    await menu();
    expect(pressed("Fit")).toBe("true");
    expect(pressed("Phone")).toBe("false");
    expect(pressed("Tablet")).toBe("false");
    expect(kind("Rotate").disabled).toBe(true);
    for (const [label, name] of [["Fit", "fit"], ["Phone", "phone"], ["Tablet", "tablet"], ["Rotate", "rotate-device"]] as const) {
      expect(kind(label).querySelector("svg")?.getAttribute("data-moss-icon")).toBe(name);
    }
    expect(document.querySelector(".cl-browser__bezel")).toBeNull();
    expect(document.querySelector(".cl-browser__stage")).toBeNull();
    await act(async () => void fireEvent.click(kind("Device")));
    await resize(640.7, 480.2);
    await flush();
    // The frame is measured as it always was: whole pixels, no inline size, the page at the frame's own size.
    expect(api.of("show")).toEqual([["a", "browser", { width: 640, height: 480 }]]);
    expect(frame().getAttribute("style")).toBeNull();
    expect(frame().parentElement?.className).toBe("cl-browser");
    expect(screen.queryByText(/×/)).toBeNull();
  });

  test("the control stands there without a tab too, and does nothing then; a closed menu takes no room", async () => {
    await mount(fakeBrowser([]));
    expect((screen.getByRole("button", { name: "Device" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    await mount(fakeBrowser([A]));
    expect(screen.queryByRole("group")).toBeNull();
  });

  test("Phone lays the page out at the phone's size inside a bezel around the frame, centred, with its true size said", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await pick("Phone");
    await resize(900, 1000);
    await flush();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 390, height: 844 }]);
    const bezel = document.querySelector(".cl-browser__bezel") as HTMLElement;
    expect(bezel.contains(frame())).toBe(true);
    expect(bezel.getAttribute("data-device")).toBe("phone");
    expect(frame().style.width).toBe("390px");
    expect(frame().style.height).toBe("844px");
    expect(screen.getByText("390 × 844")).toBeTruthy();
  });

  test("a panel too small for the phone cuts the page to what fits", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await pick("Phone");
    await resize(900, 700);
    await flush();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 390, height: 700 - 2 * BEZEL }]);
    expect(screen.getByText(`390 × ${700 - 2 * BEZEL}`)).toBeTruthy();
  });

  test("Tablet is 820 by 1180, and Rotate swaps the sides, back again on a second press", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await pick("Tablet");
    await resize(1400, 1400);
    await flush();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 820, height: 1180 }]);
    // Picking a kind closes the menu: a person opens it again to rotate.
    expect(screen.queryByRole("group", { name: "Device" })).toBeNull();
    await menu();
    expect(kind("Rotate").disabled).toBe(false);
    await act(async () => void fireEvent.click(kind("Rotate")));
    await settle();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 1180, height: 820 }]);
    expect(kind("Rotate").getAttribute("aria-pressed")).toBe("true");
    await act(async () => void fireEvent.click(kind("Rotate")));
    await settle();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 820, height: 1180 }]);
  });

  test("going back to Fit puts the page back at the panel's own size", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(900, 700);
    await flush();
    await pick("Phone");
    await resize(900, 700);
    await flush();
    await pick("Fit");
    expect(screen.queryByRole("group", { name: "Device" })).toBeNull();
    await resize(900, 640);
    await settle();
    expect(document.querySelector(".cl-browser__bezel")).toBeNull();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 900, height: 640 }]);
  });

  test("each tab keeps its own device while the panel lives", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    await resize(900, 1000);
    await flush();
    await pick("Phone");
    await resize(900, 1000);
    await flush();
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: "Plugin index" })));
    await resize(900, 1000);
    await flush();
    expect(document.querySelector(".cl-browser__bezel")).toBeNull();
    expect(api.of("show").at(-1)).toEqual(["b", "browser", { width: 900, height: 1000 }]);
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: "Docs preview" })));
    await resize(900, 1000);
    await flush();
    expect(document.querySelector(".cl-browser__bezel")?.getAttribute("data-device")).toBe("phone");
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 390, height: 844 }]);
  });

  test("the live view of a device is hidden when the panel goes away", async () => {
    const api = fakeBrowser([A]);
    const view = await mount(api);
    await pick("Phone");
    await resize(900, 1000);
    await flush();
    view.unmount();
    await flush();
    expect(api.of("hide")).toEqual([["a"]]);
  });
});

describe("the menu's keyboard and the tabs' memory", () => {
  test("picking a kind gives the keyboard back to the Device button, and Escape closes the menu the same way", async () => {
    await mount(fakeBrowser([A]));
    await menu();
    await act(async () => void fireEvent.click(kind("Phone")));
    expect(document.activeElement).toBe(kind("Device"));
    expect(screen.queryByRole("group", { name: "Device" })).toBeNull();
    await menu();
    await act(async () => void fireEvent.keyDown(kind("Rotate"), { key: "Escape" }));
    expect(screen.queryByRole("group", { name: "Device" })).toBeNull();
    expect(document.activeElement).toBe(kind("Device"));
  });

  test("a tab that goes away takes its device with it: the same id back is in Fit", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    await resize(900, 1000);
    await flush();
    await pick("Phone");
    await resize(900, 1000);
    await flush();
    expect(document.querySelector(".cl-browser__bezel")).not.toBeNull();
    await act(async () => void api.emitClosed("a"));
    await act(async () => void api.emit(A));
    await act(async () => void fireEvent.click(screen.getByRole("tab", { name: "Docs preview" })));
    await flush();
    expect(document.querySelector(".cl-browser__bezel")).toBeNull();
  });
});
