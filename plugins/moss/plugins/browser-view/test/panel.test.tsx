import { bridgeCalls, fakeCore, runtimeWith, TestLayer, type TestRuntime } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AWAY, BrowserPanel } from "../client/BrowserPanel";
import type { BrowserSpotProps } from "../client/types";
import { fakeBrowser, type FakeBrowser } from "../gallery/fake-api";
import { tabView } from "../gallery/fixtures";
import { installResizeObserver, observing, resize } from "./resize";

beforeEach(installResizeObserver);
afterEach(cleanup);

const sleep = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
/** Lets the promises the panel is waiting on settle. */
const flush = () => sleep(0);
/** Longer than the panel's resize debounce (100 ms). */
const settle = () => sleep(150);

const A = tabView("a", { title: "Docs preview", url: "http://localhost:4321/docs/" });
const B = tabView("b", { title: "Plugin index", url: "https://plugins.moss.dev/" });

/** One test layer per fake browser, so a re-render keeps the same layer. */
const layers = new WeakMap<object, TestRuntime>();
const NONE = {};
function runtimeFor(api: FakeBrowser | undefined): TestRuntime {
  const key = api ?? NONE;
  let r = layers.get(key);
  if (r === undefined) layers.set(key, (r = runtimeWith({ api: () => (api ? { browser: api } : {}) })));
  return r;
}

function tree(api: FakeBrowser | undefined, props: BrowserSpotProps) {
  return (
    <TestLayer runtime={runtimeFor(api)}>
      <BrowserPanel props={props} />
    </TestLayer>
  );
}

async function mount(api: FakeBrowser | undefined, props: BrowserSpotProps = { app: "browser", bot: "alpha" }) {
  const view = render(tree(api, props));
  await flush();
  return view;
}

const frame = () => document.querySelector(".cl-browser__frame") as HTMLElement;
const address = () => screen.getByRole("textbox", { name: "Address" }) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const tab = (name: string) => screen.getByRole("tab", { name });

async function type(text: string) {
  await act(async () => {
    fireEvent.change(address(), { target: { value: text } });
  });
  await act(async () => {
    fireEvent.keyDown(address(), { key: "Enter" });
  });
}

describe("whose tabs", () => {
  test("a bot's tab lists that bot's tabs and no one else's", async () => {
    const api = fakeBrowser([A, B, tabView("u", { title: "My page", owner: { kind: "user" } }), tabView("o", { title: "Other bot", owner: { kind: "bot", bot: "beta" } })]);
    await mount(api, { bot: "alpha" });
    expect(api.of("tabs")).toEqual([[{ owner: { kind: "bot", bot: "alpha" } }]]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Docs preview", "Plugin index"]);
  });

  test("a code session, which names no bot, lists its own tabs, never the person's (R10)", async () => {
    const api = fakeBrowser([A, tabView("u", { title: "My page", owner: { kind: "user" } }), tabView("c", { title: "Its page", owner: { kind: "session", session: "s1" } })]);
    await mount(api, { app: "browser", session: "s1" });
    expect(api.of("tabs")).toEqual([[{ owner: { kind: "session", session: "s1" } }]]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Its page"]);
  });

  test("a panel that names neither a bot nor a session lists the person's own tabs", async () => {
    const api = fakeBrowser([A, tabView("u", { title: "My page", owner: { kind: "user" } })]);
    await mount(api, { app: "browser" });
    expect(api.of("tabs")).toEqual([[{ owner: { kind: "user" } }]]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["My page"]);
  });

  test("in React's strict mode, which runs every effect twice, one watch stays and one show goes out", async () => {
    const api = fakeBrowser([A]);
    render(<StrictMode>{tree(api, { bot: "alpha" })}</StrictMode>);
    await flush();
    await resize(400, 300);
    await flush();
    expect(api.watchers).toBe(1);
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(api.of("show")).toEqual([["a", "browser", { width: 400, height: 300 }]]);
  });

  test("a tab with no title is named by its host, and a blank one is a new tab", async () => {
    const api = fakeBrowser([tabView("a", { url: "https://www.example.com/x" }), tabView("b", { url: "about:blank" })]);
    await mount(api);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["www.example.com", "New tab"]);
  });
});

describe("watching", () => {
  test("a late list cannot bring back a page closed while it loaded, even after a title update", async () => {
    const api = fakeBrowser([A, B]);
    const list = Promise.withResolvers<typeof A[]>();
    api.tabs = () => list.promise;
    await mount(api);
    act(() => { api.emit({ ...B, title: "Closing" }); api.emitClosed(B.id); });
    await act(async () => { list.resolve([A, B]); await list.promise; });
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Docs preview"]);
  });

  test("a change the browser reports re-draws the row, and a new tab joins it", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(api.watchers).toBe(1);
    await act(async () => api.emit({ ...A, title: "Docs, renamed", loading: true }));
    expect(tab("Docs, renamed").getAttribute("aria-busy")).toBe("true");
    await act(async () => api.emit(B));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });

  test("a tab the browser says is gone leaves the row", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await act(async () => api.emit(B));
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(1);
    const before = screen.getAllByRole("tab").length;
    await act(async () => api.emitClosed(B.id));
    expect(screen.getAllByRole("tab").length).toBe(before - 1);
  });

  test("another owner's tab never joins the row, and unmounting stops watching", async () => {
    const api = fakeBrowser([A]);
    const view = await mount(api);
    await act(async () => api.emit(tabView("o", { title: "Other bot", owner: { kind: "bot", bot: "beta" } })));
    await act(async () => api.emit(tabView("u", { title: "Mine", owner: { kind: "user" } })));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    view.unmount();
    expect(api.watchers).toBe(0);
  });

  test("a tab the user holds and a page that is loading say so", async () => {
    const api = fakeBrowser([{ ...A, loading: true }, { ...B, heldByUser: true }]);
    await mount(api);
    expect(tab("Docs preview").getAttribute("aria-busy")).toBe("true");
    expect(frame().getAttribute("aria-busy")).toBe("true");
    expect(tab("Plugin index").getAttribute("title")).toContain("You are using this tab. The bot can see it, but can't click or type until you give it back.");
    expect(tab("Plugin index").parentElement?.hasAttribute("data-held")).toBe(true);
    expect(tab("Docs preview").parentElement?.hasAttribute("data-held")).toBe(false);
  });

  test("a held tab has a Give back where the plugin API serves giveBack; pressing it gives the tab back, and the bot's tab is no longer held", async () => {
    const api = fakeBrowser([{ ...A, heldByUser: true }, B]);
    await mount(api);
    // Not held: no control. Held and active: Give back.
    expect(screen.queryByRole("button", { name: "Give back" })).not.toBeNull();
    await act(async () => { fireEvent.click(button("Give back")); });
    await flush();
    expect(api.of("giveBack")).toEqual([["a"]]);
    expect(api.all.find((t) => t.id === "a")?.heldByUser).toBe(false);
    expect(screen.queryByRole("button", { name: "Give back" })).toBeNull();
    expect(tab("Docs preview").parentElement?.hasAttribute("data-held")).toBe(false);
    // The person takes it again (the browser says so): the control is back.
    await act(async () => api.emit({ ...A, heldByUser: true }));
    expect(screen.queryByRole("button", { name: "Give back" })).not.toBeNull();
    // A give-back the browser refuses says so in the bar, and the tab stays held.
    api.failNext("giveBack", "the host isn't running");
    await act(async () => { fireEvent.click(button("Give back")); });
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't give the tab back.");
    expect(screen.getByRole("alert").textContent).toContain("the host isn't running");
    expect(tab("Docs preview").parentElement?.hasAttribute("data-held")).toBe(true);
  });

  test("a tab that is not held has no Give back; neither has a panel whose plugin API cannot give a tab back", async () => {
    const plain = fakeBrowser([A, B]);
    await mount(plain);
    expect(screen.queryByRole("button", { name: "Give back" })).toBeNull();
    cleanup();
    const without = fakeBrowser([{ ...A, heldByUser: true }]);
    (without as { giveBack?: unknown }).giveBack = undefined;
    await mount(without);
    expect(tab("Docs preview").parentElement?.hasAttribute("data-held")).toBe(true);
    expect(screen.queryByRole("button", { name: "Give back" })).toBeNull();
  });

  test("a different bot's tab reloads the list and puts the old tab back", async () => {
    const api = fakeBrowser([A, tabView("o", { title: "Other bot", owner: { kind: "bot", bot: "beta" } })]);
    const view = await mount(api, { bot: "alpha" });
    await resize(400, 300);
    await flush();
    view.rerender(tree(api, { bot: "beta" }));
    await flush();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Other bot"]);
    expect(api.of("hide")).toEqual([["a"]]);
    expect(api.of("show").at(-1)).toEqual(["o", "browser", { width: 400, height: 300 }]);
  });
});

describe("the live view", () => {
  test("nothing is shown until the frame has a size; then the active tab is shown at it, in whole pixels", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    expect(api.of("show")).toEqual([]);
    await resize(400.6, 300.2);
    await flush();
    expect(api.of("show")).toEqual([["a", "browser", { width: 400, height: 300 }]]);
    expect(frame().children).toHaveLength(0);
  });

  test("resizes wait for the frame to settle, and then move the tab once, at the last size", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    await resize(410, 300);
    await resize(420, 310);
    await resize(430, 320);
    await flush();
    expect(api.of("show")).toHaveLength(1);
    await settle();
    expect(api.of("show")).toEqual([
      ["a", "browser", { width: 400, height: 300 }],
      ["a", "browser", { width: 430, height: 320 }],
    ]);
  });

  test("a resize that ends where it began moves nothing", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    await resize(500, 300);
    await resize(400, 300);
    await settle();
    expect(api.of("show")).toHaveLength(1);
  });

  test("choosing another tab puts the old one back and shows the new one, without waiting", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    await resize(400, 300);
    await flush();
    api.calls.length = 0;
    await act(async () => fireEvent.click(tab("Plugin index")));
    await flush();
    expect(api.calls.filter((c) => c.method === "hide" || c.method === "show").map((c) => [c.method, ...c.args])).toEqual([
      ["hide", "a"],
      ["show", "b", "browser", { width: 400, height: 300 }],
    ]);
    expect(tab("Plugin index").getAttribute("aria-selected")).toBe("true");
  });

  test("closing the panel puts the shown tab back", async () => {
    const api = fakeBrowser([A]);
    const view = await mount(api);
    await resize(400, 300);
    await flush();
    view.unmount();
    await flush();
    expect(api.of("hide")).toEqual([["a"]]);
    expect(observing()).toBe(0);
  });

  test("a frame with no area (a hidden panel) puts the tab back, and showing it again shows the tab again", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    await resize(0, 0);
    await flush();
    expect(api.of("hide")).toEqual([["a"]]);
    await resize(400, 300);
    await flush();
    expect(api.of("show")).toHaveLength(2);
  });

  test("where the browser has the tab in the view, the frame is empty; before that it says what goes there", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(frame().textContent).toContain("The live page shows here");
    await resize(400, 300);
    await flush();
    expect(frame().textContent).toBe("");
  });

  test("when another panel takes the live view, the frame holds the tab's last picture, marked paused; using it brings the view back (R8)", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    expect(screen.queryByRole("status")).toBeNull();
    // Another panel showed its own tab in the view, so the browser put this one back.
    await act(async () => api.emit({ ...api.all.find((t) => t.id === "a")!, place: "headless" }));
    await flush();
    expect(screen.getByRole("status").textContent).toContain("Paused");
    expect(api.of("screenshot")).toEqual([["a", { format: "jpeg", quality: 70 }]]);
    const still = button("Show the live page here");
    expect(frame().contains(still)).toBe(true);
    expect((still.querySelector("img") as HTMLImageElement).src).toStartWith("data:image/jpeg;base64,");
    expect(screen.getByRole("status").compareDocumentPosition(frame()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => fireEvent.click(still));
    await flush();
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 400, height: 300 }]);
    expect(screen.queryByRole("status")).toBeNull();
    expect(frame().textContent).toBe("");
  });

  test("lane F's host says this panel was used last: it takes the live view back (R8); used last again while live, nothing is sent", async () => {
    const api = fakeBrowser([A]);
    const view = render(tree(api, { app: "browser", bot: "alpha", usedLast: true }));
    await flush();
    await resize(400, 300);
    await flush();
    const shows = api.of("show").length;
    // Another panel (in another tab) was used and took the live view.
    view.rerender(tree(api, { app: "browser", bot: "alpha", usedLast: false }));
    await act(async () => api.emit({ ...api.all.find((t) => t.id === "a")!, place: "headless" }));
    await flush();
    expect(screen.getByRole("status").textContent).toContain("Paused");
    expect(api.of("show").length).toBe(shows);
    // The person comes back to this panel.
    view.rerender(tree(api, { app: "browser", bot: "alpha", usedLast: true }));
    await flush();
    expect(api.of("show").length).toBe(shows + 1);
    expect(api.of("show").at(-1)).toEqual(["a", "browser", { width: 400, height: 300 }]);
    expect(screen.queryByRole("status")).toBeNull();
    // Used last again (a click inside it), while it already has the live view: no second show.
    view.rerender(tree(api, { app: "browser", bot: "alpha", usedLast: false }));
    view.rerender(tree(api, { app: "browser", bot: "alpha", usedLast: true }));
    await flush();
    expect(api.of("show").length).toBe(shows + 1);
  });

  test("a tab that was never live here is not paused: the frame says what goes there", async () => {
    const api = fakeBrowser([A], { shows: false });
    await mount(api);
    await resize(400, 300);
    await flush();
    expect(screen.queryByRole("status")).toBeNull();
    expect(frame().textContent).toContain("The live page shows here");
    expect(api.of("screenshot")).toEqual([]);
  });

  test("the frame is where the host places the live view: useViewFrame(\"browser\") tells the app its place, and lets go on unmount", async () => {
    const api = fakeBrowser([A]);
    const view = render(tree(api, { app: "browser", bot: "alpha" }));
    await flush();
    const told = () => bridgeCalls("viewFrame").filter((c) => c.args[0] === "browser");
    expect(told().length).toBeGreaterThan(0);
    view.unmount();
    expect(told().at(-1)?.args[1]).toBeNull();
  });

  test("a page that didn't load: the frame says so with the reason in plain words, the live view steps aside, Try again asks for the page, and the page takes the frame once it is there", async () => {
    const api = fakeBrowser([tabView("a", { title: "", url: "https://nowhere.moss.dev/start", failed: "ERR_NAME_NOT_RESOLVED" })]);
    await mount(api);
    await resize(600, 400);
    await settle();
    expect(frame().textContent).toContain("This page didn't load");
    expect(frame().textContent).toContain("There is no site with this name.");
    expect(frame().textContent).not.toContain("ERR_");
    expect(api.of("show")).toEqual([]);
    await act(async () => { fireEvent.click(button("Try again")); });
    expect(api.of("navigate")).toEqual([["a", "https://nowhere.moss.dev/start"]]);
    // While it is asked for, the button says so and takes no second press.
    await act(async () => { api.emit(tabView("a", { url: "https://nowhere.moss.dev/start", failed: "ERR_NAME_NOT_RESOLVED", loading: true })); });
    expect(button("Trying again…").disabled).toBe(true);
    // It is there now: the live view comes back.
    await act(async () => { api.emit(tabView("a", { title: "Start", url: "https://nowhere.moss.dev/start" })); });
    await settle();
    expect(frame().textContent).not.toContain("didn't load");
    expect(api.of("show").length).toBe(1);
  });

  test("a page that fails while it is in the view leaves the view, and is not called paused", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(600, 400);
    await settle();
    await act(async () => { api.emit(tabView("a", { title: "", url: "https://down.moss.dev/", place: "shown", failed: "ERR_CONNECTION_REFUSED" })); });
    await settle();
    expect(api.of("hide")).toEqual([["a"]]);
    expect(frame().textContent).toContain("Nothing answers at this address.");
    expect(document.querySelector(".cl-browser__still")).toBeNull();
  });

  test("with no tab the frame says so, and nothing is shown", async () => {
    const api = fakeBrowser([]);
    await mount(api);
    await resize(400, 300);
    await flush();
    expect(frame().textContent).toContain("No tab open");
    expect(api.of("show")).toEqual([]);
  });

  test("nothing in the panel sits over the frame", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    api.failNext("navigate", "Pages from files aren't allowed.");
    await type("file:///etc/hosts");
    const f = frame();
    // The frame is the last thing in the panel's flow (the annotate strip is not mounted), the failure notice is
    // above it, and nothing has an inline position or sits inside the frame.
    expect(f.nextElementSibling).toBeNull();
    expect(screen.getByRole("alert").compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(f.children).toHaveLength(0);
    expect(document.querySelectorAll("[style]")).toHaveLength(0);
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});

describe("lane F's panel host", () => {
  test("the tab row goes in the host's header row, where the host's title steps aside; without one the panel draws its own", async () => {
    const head = document.createElement("div");
    head.className = "cl-panel__head-main";
    document.body.appendChild(head);
    try {
      const api = fakeBrowser([A, B]);
      const view = await mount(api, { app: "browser", bot: "alpha", header: head });
      const own = head.querySelector(":scope > .cl-panel__head-own");
      expect(own).not.toBeNull();
      expect(own!.querySelector('[role="tablist"]')).not.toBeNull();
      expect([...own!.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual(["Docs preview", "Plugin index"]);
      expect(view.container.querySelector(".cl-browser-panel__head")).toBeNull();
      // The row still drives the panel from up there.
      await act(async () => fireEvent.click(tab("Plugin index")));
      expect(tab("Plugin index").getAttribute("aria-selected")).toBe("true");
      // The host's row goes (another layout): the panel draws the row itself again.
      view.rerender(tree(api, { app: "browser", bot: "alpha", header: null }));
      await flush();
      expect(head.querySelector(".cl-panel__head-own")).toBeNull();
      expect(view.container.querySelector(".cl-browser-panel__head [role=\"tablist\"]")).not.toBeNull();
    } finally {
      head.remove();
    }
  });
});

describe("tabs", () => {
  test("a new tab opens for the owner, in the view, and takes over", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await resize(400, 300);
    await flush();
    await act(async () => fireEvent.click(button("New tab")));
    await flush();
    expect(api.of("open")).toEqual([[{ owner: { kind: "bot", bot: "alpha" }, show: { view: "browser", viewport: { width: 400, height: 300 } } }]]);
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(tab("New tab").getAttribute("aria-selected")).toBe("true");
    expect(api.of("hide")).toEqual([["a"]]);
    expect(api.of("show").at(-1)).toEqual(["t1", "browser", { width: 400, height: 300 }]);
  });

  test("a code session's new tab is its own (R10)", async () => {
    const api = fakeBrowser([]);
    await mount(api, { app: "browser", session: "s1" });
    await act(async () => fireEvent.click(button("New tab")));
    await flush();
    // No frame size yet: opened headless, and the live view shows it once the frame has one.
    expect(api.of("open")).toEqual([[{ owner: { kind: "session", session: "s1" } }]]);
  });

  test("closing the tab shown hands the view to its neighbour; closing the last says there is none", async () => {
    const api = fakeBrowser([A, B]);
    await mount(api);
    await resize(400, 300);
    await flush();
    await act(async () => fireEvent.click(button("Close Docs preview")));
    await flush();
    expect(api.of("close")).toEqual([["a"]]);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Plugin index"]);
    expect(api.of("show").at(-1)).toEqual(["b", "browser", { width: 400, height: 300 }]);
    await act(async () => fireEvent.click(button("Close Plugin index")));
    await flush();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(frame().textContent).toContain("No tab open");
    // A tab that is already closed is not asked to hide with an error on screen.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  for (const why of ["there's no tab a that this caller can use", "the connection is closed", "MOSS Code isn't running", "Studio is offline"]) {
    test("a browser tab closes quietly after " + why, async () => {
      const api = fakeBrowser([A]);
      await mount(api);
      api.failNext("close", why);
      await act(async () => fireEvent.click(button("Close Docs preview")));
      await flush();
      expect(screen.queryAllByRole("tab")).toHaveLength(0);
      expect(screen.queryByRole("alert")).toBeNull();
    });
  }

  test("a close the browser refuses puts the tab back and says why", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    api.failNext("close", "The tab is busy.");
    await act(async () => fireEvent.click(button("Close Docs preview")));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't close that tab. The tab is busy.");
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    api.failNext("close", "The tab is busy.");
    await act(async () => fireEvent.click(button("Close Docs preview")));
    await flush();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a new tab the browser cannot open says so", async () => {
    const api = fakeBrowser([]);
    await mount(api);
    api.failNext("open", "No browser is running.");
    await act(async () => fireEvent.click(button("New tab")));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't open a new tab. No browser is running.");
  });
});

describe("the address bar", () => {
  test("shows the page's address, and what is typed goes to the browser, with https:// added to a host", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(address().value).toBe("http://localhost:4321/docs/");
    await type("  moss.dev/docs ");
    expect(api.of("navigate")).toEqual([["a", "https://moss.dev/docs"]]);
    // The browser's answer is the new address.
    expect(address().value).toBe("https://moss.dev/docs");
  });

  test("an address with a scheme, or that is no host, goes as typed", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await type("http://example.org/x");
    await type("two words");
    expect(api.of("navigate")).toEqual([
      ["a", "http://example.org/x"],
      ["a", "two words"],
    ]);
  });

  test("what the browser refuses shows in plain words by the bar, and the typed address stays to be fixed", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    api.failNext("navigate", "Pages from files on this environment aren't allowed.");
    await type("file:///etc/hosts");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't open that address. Pages from files on this environment aren't allowed.");
    expect(address().value).toBe("file:///etc/hosts");
    expect(address().getAttribute("aria-invalid")).toBe("true");
    // The next try clears it.
    await type("example.com");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(address().value).toBe("https://example.com");
  });

  test("with no tab there is nothing to type into", async () => {
    await mount(fakeBrowser([]));
    expect(address().disabled).toBe(true);
  });
});

describe("back, forward and reload", () => {
  test("follow the page's own history: off where there is nowhere to go", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(button("Back").disabled).toBe(true);
    expect(button("Forward").disabled).toBe(true);
    expect(api.of("cdp")[0]).toEqual(["a", "Page.getNavigationHistory", undefined]);
  });

  test("back and forward go to the entry before and after the current one", async () => {
    const api = fakeBrowser([A]);
    api.history.a = {
      currentIndex: 1,
      entries: [
        { id: 11, url: "https://one.test/" },
        { id: 12, url: "https://two.test/" },
        { id: 13, url: "https://three.test/" },
      ],
    };
    await mount(api);
    expect(button("Back").disabled).toBe(false);
    expect(button("Forward").disabled).toBe(false);
    await act(async () => fireEvent.click(button("Back")));
    await act(async () => fireEvent.click(button("Forward")));
    expect(api.of("cdp").filter((c) => c[1] === "Page.navigateToHistoryEntry")).toEqual([
      ["a", "Page.navigateToHistoryEntry", { entryId: 11 }],
      ["a", "Page.navigateToHistoryEntry", { entryId: 13 }],
    ]);
  });

  test("the buttons follow the page as it moves", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    expect(button("Back").disabled).toBe(true);
    api.history.a = {
      currentIndex: 1,
      entries: [
        { id: 1, url: "http://localhost:4321/docs/" },
        { id: 2, url: "https://example.org/" },
      ],
    };
    await act(async () => api.emit({ ...A, url: "https://example.org/" }));
    await flush();
    expect(button("Back").disabled).toBe(false);
    expect(button("Forward").disabled).toBe(true);
  });

  test("reload reloads the page, and a failure is said", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    await act(async () => fireEvent.click(button("Reload")));
    expect(api.of("cdp").at(-1)).toEqual(["a", "Page.reload", undefined]);
    api.failNext("cdp:Page.reload", "The page is gone.");
    await act(async () => fireEvent.click(button("Reload")));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't reload the page. The page is gone.");
  });

  test("with no tab, none of the three works", async () => {
    await mount(fakeBrowser([]));
    expect(button("Back").disabled).toBe(true);
    expect(button("Forward").disabled).toBe(true);
    expect(button("Reload").disabled).toBe(true);
  });
});

describe("failures", () => {
  test("a tab that cannot be shown says so, and the list is read again", async () => {
    const api = fakeBrowser([A]);
    await mount(api);
    api.failNext("show", "The tab has gone.");
    const before = api.of("tabs").length;
    await resize(400, 300);
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Couldn't show the page here. The tab has gone.");
    expect(api.of("tabs").length).toBe(before + 1);
  });

  test("a list that cannot be read says so", async () => {
    const api = fakeBrowser([A]);
    api.failNext("tabs", "The browser isn't running.");
    await mount(api);
    expect(screen.getByRole("alert").textContent).toBe("Couldn't load the tabs. The browser isn't running.");
  });

  test("without a browser in the plugin API, the panel says it isn't available and does nothing", async () => {
    await mount(undefined);
    expect(screen.getByRole("alert").textContent).toBe("The browser isn't available here.");
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();
  });
});

describe("as the host's page tab (the shell's side panel: one tab per page)", () => {
  const hostFor = (over: Partial<NonNullable<BrowserSpotProps["pages"]>> = {}) => {
    const log = { pages: [] as string[][], took: [] as [string, string][], info: [] as Record<string, unknown>[] };
    const host: NonNullable<BrowserSpotProps["pages"]> = {
      tab: "t1",
      page: undefined,
      taken: [],
      onPage: (t, p) => { log.took.push([t, p]); },
      onList: (l) => { log.pages.push([...l]); },
      onInfo: (i) => { log.info.push(i); },
      control: { current: null },
      ...over,
    };
    return { host, log };
  };

  test("it shows the one page the host names, draws no row of tabs, and tells the host every page and each one's name", async () => {
    const api = fakeBrowser([A, B]);
    const { host, log } = hostFor({ page: "b" });
    await mount(api, { app: "browser", bot: "alpha", pages: host });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(address().value).toBe("https://plugins.moss.dev/");
    expect(log.pages.at(-1)).toEqual(["a", "b"]);
    expect(log.info.at(-1)).toMatchObject({ a: { title: "Docs preview" }, b: { title: "Plugin index" } });
  });

  test("each page's site icon goes to the host with its name; a page with none has none", async () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const { host, log } = hostFor({ page: "a" });
    await mount(fakeBrowser([{ ...A, icon }, B]), { app: "browser", bot: "alpha", pages: host });
    expect(log.info.at(-1)).toMatchObject({ a: { title: "Docs preview", icon } });
    expect(log.info.at(-1)!.b).not.toHaveProperty("icon");
  });

  test("its own row draws a page's site icon as an image, and the globe for one with none", async () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    await mount(fakeBrowser([{ ...A, icon }, B]));
    const imgs = [...document.querySelectorAll<HTMLImageElement>("[role=tab] img[data-site-icon]")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual([icon]);
  });

  test("a tab with no page takes a page no other tab shows; with none free it opens nothing of its own, and the address typed opens the page", async () => {
    const api = fakeBrowser([A, B]);
    const first = hostFor({ taken: ["a"] });
    const view = await mount(api, { app: "browser", bot: "alpha", pages: first.host });
    expect(first.log.took).toEqual([["t1", "b"]]);
    view.unmount();
    const api2 = fakeBrowser([A]);
    const second = hostFor({ taken: ["a"] });
    await mount(api2, { app: "browser", bot: "alpha", pages: second.host });
    await flush();
    // No page of its own: nothing opened, nothing claimed, and the address line is ready.
    expect(api2.of("open")).toEqual([]);
    expect(second.log.took).toEqual([]);
    expect(address().disabled).toBe(false);
    await type("example.org");
    await flush();
    expect(api2.of("open")).toHaveLength(1);
    // (the host in this test never gives the page back as `page`, so the tab claims it again: only the page matters)
    expect(second.log.took.length).toBeGreaterThan(0);
    expect(second.log.took[0]![1]).not.toBe("a");
  });

  test("a new tab given an address opens it at once, and only once, even with a free page there", async () => {
    const api = fakeBrowser([A, B]);
    const { host, log } = hostFor({ taken: ["a"] });
    fireEvent.click(document.body); // the person pressed the address, in the window around the panel
    await mount(api, { app: "browser", bot: "alpha", pages: { ...host, address: "http://localhost:5173/" } });
    await flush();
    await flush();
    expect(api.of("open")).toHaveLength(1);
    expect(JSON.stringify(api.of("open"))).toContain("http://localhost:5173/");
    expect(log.took.map((t) => t[1])).not.toContain("b");
  });

  test("a restored address waits for a new press, stays in the bar and opens the right page", async () => {
    const api = fakeBrowser([A, B]);
    const { host, log } = hostFor({ taken: ["a"] });
    const savedAddress = "http://localhost:5173/harvest";
    await mount(api, { app: "browser", bot: "alpha", pages: { ...host, savedAddress } });
    await flush();
    expect([address().value, api.of("open"), log.took]).toEqual([savedAddress, [], []]);
    fireEvent.click(button("Show the live page here"));
    await flush();
    expect(api.of("open")).toHaveLength(1);
    expect(JSON.stringify(api.of("open"))).toContain(savedAddress);
  });

  test("a person's new browser tab focuses its address line, once; a bot's or a restored one does not", async () => {
    const asked = hostFor({ focus: true });
    let told = 0;
    asked.host.onFocused = () => { told++; };
    const first = await mount(fakeBrowser([A]), { app: "browser", bot: "alpha", pages: { ...asked.host, taken: ["a"] } });
    expect(document.activeElement).toBe(address());
    expect(told).toBe(1);
    first.unmount();
    const quiet = hostFor({ focus: false, taken: ["a"] });
    await mount(fakeBrowser([A]), { app: "browser", bot: "alpha", pages: quiet.host });
    expect(document.activeElement).not.toBe(address());
  });

  test("the host closes a page through the handle the panel gives while it is mounted, and the handle goes with the panel", async () => {
    const api = fakeBrowser([A, B]);
    const { host, log } = hostFor({ page: "a" });
    const view = await mount(api, { app: "browser", bot: "alpha", pages: host });
    expect(host.control.current).not.toBeNull();
    fireEvent.click(document.body); // the person pressed the page's cross, in the window's row of tabs
    api.failNext("close", "The tab is busy.");
    await expect(host.control.current!.close("b")).rejects.toThrow("The tab is busy.");
    await flush();
    expect(log.pages.at(-1)).toContain("b");
    fireEvent.click(document.body);
    await act(async () => { await host.control.current!.close("b"); });
    await flush();
    expect(log.pages.at(-1)).toEqual(["a"]);
    view.unmount();
    expect(host.control.current).toBeNull();
  });

  test("with no host the panel keeps its own row of tabs", async () => {
    await mount(fakeBrowser([A, B]));
    expect(screen.getByRole("tablist")).toBeTruthy();
  });
});

describe("a session's empty page and a page's menu", () => {
  const COMPUTERS = [{ name: "Studio", link: "self" }, { name: "Notebook", link: "direct" }];
  const layer = (api: FakeBrowser, o: { servers?: object; menu?: string } = {}) => runtimeWith({
    api: () => ({ browser: api, computers: { list: async () => COMPUTERS } }) as never,
    core: () => fakeCore({ "session.servers": () => o.servers ?? { servers: [] } } as never),
    menu: () => o.menu ?? null,
  });

  test("the session's servers are asked of the engine; one on this environment is this browser's localhost, one on another says where it is", async () => {
    const api = fakeBrowser([]);
    const servers = { servers: [{ url: "http://localhost:5173/", computer: "Studio", title: "bun run dev" }, { url: "http://localhost:3000/", computer: "Notebook", title: "vite" }] };
    render(<TestLayer runtime={layer(api, { servers })}><BrowserPanel props={{ app: "browser", session: "s_1", pages: { tab: "t1", page: undefined, taken: [], onPage: () => {}, onList: () => {}, onInfo: () => {}, control: { current: null } } } as never} /></TestLayer>);
    await flush();
    expect(screen.getByText("Browse with your agent")).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByText("Detect dev server")); });
    await flush();
    expect([...document.querySelectorAll(".cl-browser__server")].map((e) => [e.tagName, e.textContent])).toEqual([["BUTTON", "localhost:5173bun run dev"], ["BUTTON", "localhost:3000vite, runs on Notebook"]]);
    await act(async () => { fireEvent.click(document.querySelector("button.cl-browser__server")!); });
    await flush();
    expect((await api.tabs()).map((t) => t.url)).toEqual(["http://localhost:5173/"]);
  });

  test("a page the app didn't open in the person's browser is said, not passed over", async () => {
    render(<TestLayer runtime={layer(fakeBrowser([A]), { menu: "outside" })}><BrowserPanel props={{ app: "browser", bot: "alpha" }} /></TestLayer>);
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "More" })); });
    await flush();
    expect(screen.getByText("The page wasn't opened in your browser. Choose it in the menu again.")).toBeDefined();
  });

  test("a server on another environment opens there: the panel says where the page runs, and what needs its own browser here is off", async () => {
    const api = fakeBrowser([]);
    const pages: string[] = [];
    const open = api.open.bind(api);
    api.open = async (o) => { const t = await open(o); const away = { ...t, id: `${AWAY}1`, computer: o.computer!, owner: o.owner }; api.emit(away); return away; };
    const servers = { servers: [{ url: "http://localhost:3000/", computer: "Notebook", title: "vite" }] };
    const at = (page: string | undefined) => <TestLayer runtime={rt}><BrowserPanel props={{ app: "browser", session: "s_1", pages: { tab: "t1", page, taken: [], onPage: (_t: string, p: string) => { pages.push(p); }, onList: () => {}, onInfo: () => {}, control: { current: null } } } as never} /></TestLayer>;
    const rt = layer(api, { servers });
    const view = render(at(undefined));
    await flush();
    await act(async () => { fireEvent.click(screen.getByText("Detect dev server")); });
    await flush();
    await act(async () => { fireEvent.click(document.querySelector("button.cl-browser__server")!); });
    await flush();
    expect(api.of("open")[0]![0]).toMatchObject({ owner: { kind: "session", session: "s_1" }, url: "http://localhost:3000/", computer: "Notebook" });
    expect([...new Set(pages)]).toEqual([`${AWAY}1`]);
    view.rerender(at(`${AWAY}1`));
    await flush();
    expect(screen.getByText("This page runs on Notebook. You see pictures of it until you take over.")).toBeDefined();
    expect(["Back", "Forward", "Device"].map((name) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled)).toEqual([true, true, true]);
    expect(api.of("cdp")).toEqual([]);
    await act(async () => { api.emit({ ...api.all.find((t) => t.id === `${AWAY}1`)!, heldByUser: true }); });
    expect(screen.getByText("This page runs on Notebook. You have it now; your agent waits until you give it back.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Give back" })).toBeDefined();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "More" })); });
    await flush();
    expect(bridgeCalls("menu").at(-1)!.args[0]).toEqual([
      { id: "copy", label: "Copy address" }, { label: "Copy: not possible from a page on Notebook", enabled: false }] as never);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload" })); });
    await flush();
    expect(api.of("navigate")).toEqual([[`${AWAY}1`, "http://localhost:3000/"]]);
  });

  test("the id of such a tab begins as the protocol says", () => {
    expect(readFileSync(join(import.meta.dir, "../../../../../packages/protocol/src/browser.ts"), "utf8")).toContain(`export const AWAY_TAB_PREFIX = "${AWAY}";`);
  });

  test("the page's menu reloads it without the cache", async () => {
    const api = fakeBrowser([A]);
    const calls: unknown[][] = [];
    const cdp = api.cdp.bind(api);
    api.cdp = ((tab: string, method: string, params?: Record<string, unknown>) => { calls.push([tab, method, params]); return cdp(tab, method, params); }) as typeof api.cdp;
    render(<TestLayer runtime={layer(api, { menu: "reload" })}><BrowserPanel props={{ app: "browser", bot: "alpha" }} /></TestLayer>);
    await flush();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "More" })); });
    await flush();
    expect(calls).toContainEqual(["a", "Page.reload", { ignoreCache: true }]);
  });
});
