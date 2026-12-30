// What the person started (a device, a plugin, a setting) is placed over the page's body, and only that: a change says its subject.
// An agent's request, a bot's, a routine's and a change with no subject are the window's or the island's, never this page's.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { act, cleanup, render } from "@testing-library/react";
import { card, fakeApi, fakeApprovals, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { SettingsCards, isOwnChange } from "../client/SettingsCards";

afterEach(cleanup);

async function mount() {
  const approvals = fakeApprovals();
  const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
  const view = render(<TestLayer runtime={runtime}><SettingsCards /></TestLayer>);
  await act(() => settle(10));
  return { approvals, view };
}

describe("the cards Settings places", () => {
  test("which cards are its own", () => {
    expect(isOwnChange(card("a", { subject: "device-add" }))).toBe(true);
    expect(isOwnChange(card("b"))).toBe(false); // a change with no subject: nothing is read from it
    expect(isOwnChange(card("c", { subject: "device-add", origin: "bot" }))).toBe(false);
    expect(isOwnChange(card("d", { kind: "tool", subject: "device-add" }))).toBe(false);
    expect(isOwnChange(card("e", { kind: "plugin-ok" }))).toBe(true); // a plugin added in a terminal while Settings is open
    expect(isOwnChange(card("f", { kind: "plugin-ok", origin: "bot", bot: "luna" }))).toBe(false);
  });

  test("a device's add card is placed over the page with one frame for its title, one for its words and one button per answer; nothing for any other card", async () => {
    const { approvals, view } = await mount();
    expect(view.container.querySelector("[data-settings-cards]")).toBeNull();
    act(() => approvals.set([card("card-add", { subject: "device-add" }), card("card-tool", { kind: "tool", origin: "bot" }), card("card-plain")]));
    await act(() => settle(10));
    const section = view.container.querySelector("[data-settings-cards]")!;
    expect(section).toBeTruthy();
    expect(section.querySelectorAll("[data-moss-card]")).toHaveLength(1);
    const frames = [...section.querySelectorAll("iframe")].map((f) => f.getAttribute("data-moss-sealed"));
    expect(frames).toEqual(["field:title", "field:what", "button:deny", "button:approve"]);
  });

  test("the question is never cut: its frame is as tall as its page says its words are, however many lines that is", async () => {
    const approvals = fakeApprovals([card("card-dev", { subject: "dev-folder" })]);
    const runtime = runtimeWith({
      spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals,
      titledCards: ["card-dev"], sealedText: (_id: string, element: string) => (element === "field:title" ? "Keep loading a plugin you're developing for another 24 hours?" : "Yes"),
    } as never);
    const view = render(<TestLayer runtime={runtime}><SettingsCards /></TestLayer>);
    await act(() => settle(10));
    const title = view.container.querySelector<HTMLIFrameElement>('iframe[data-moss-sealed="field:title"]')!;
    // Two lines and five, as the page of the title counts them (16 px letters, 1.38 lines).
    for (const height of [45, 111]) {
      act(() => { window.dispatchEvent(new MessageEvent("message", { data: { mossSealedSize: { height } }, source: title.contentWindow })); });
      expect(title.style.height).toBe(`${height}px`);
    }
  });

  test("a plugin added while Settings is open is asked in it; one that waited before Settings was opened doesn't cover it", async () => {
    const { approvals, view } = await mount();
    act(() => approvals.set([card("card-old", { kind: "plugin-ok", issuedAt: Date.now() - 60_000 }), card("card-new", { kind: "plugin-ok", issuedAt: Date.now() + 5 })]));
    await act(() => settle(10));
    expect([...view.container.querySelectorAll("[data-moss-card]")].map((e) => e.getAttribute("data-moss-card"))).toEqual(["card-new"]);
  });

  test("with no Settings open the window asks for a card by its id, however long it waited, and for no one else's", async () => {
    const approvals = fakeApprovals([card("card-old", { kind: "plugin-ok", issuedAt: Date.now() - 60_000 }), card("card-other", { kind: "plugin-ok", issuedAt: Date.now() + 5 }), card("card-bots", { kind: "plugin-ok", wantedByOther: true })]);
    const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
    const view = render(<TestLayer runtime={runtime}><SettingsCards only={["card-old", "card-bots"]} /></TestLayer>);
    await act(() => settle(10));
    expect([...view.container.querySelectorAll("[data-moss-card]")].map((e) => e.getAttribute("data-moss-card"))).toEqual(["card-old"]);
  });

  test("a plugin's points stand once, in plain words; the technical words for them are a press away, and a card that has none has no press for them", async () => {
    const approvals = fakeApprovals();
    const words: Record<string, string> = { "field:title": "Add this plugin?", "field:source": "You added it in the app.", "field:what": "It runs code on your environments.", "field:detail": "word-count runs code on your environments." };
    const runtime = runtimeWith({
      spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals,
      sealedText: (id: string, element: string) => (id === "card-bare" && element === "field:detail" ? undefined : words[element]),
    } as never);
    const view = render(<TestLayer runtime={runtime}><SettingsCards /></TestLayer>);
    await act(() => settle(10));
    act(() => approvals.set([card("card-new", { kind: "plugin-ok", issuedAt: Date.now() + 5 }), card("card-bare", { kind: "plugin-ok", issuedAt: Date.now() + 5 })]));
    await act(() => settle(20));
    const more = (id: string) => view.container.querySelector<HTMLElement>(`[data-moss-card="${id}"] .cl-settings__card-more`)!;
    const text = more("card-new").querySelector<HTMLElement>(":scope > div")!, press = more("card-new").querySelector("button")!;
    // The frame is inside the fold alone; closed, the fold takes no room, and nothing in it can be reached.
    expect(view.container.querySelectorAll('[data-moss-card="card-new"] iframe[data-moss-sealed="field:detail"]')).toHaveLength(1);
    expect([text.querySelector("iframe") !== null, press.getAttribute("aria-expanded"), text.hasAttribute("data-open")]).toEqual([true, "false", false]);
    act(() => press.click());
    expect([press.getAttribute("aria-expanded"), text.hasAttribute("data-open")]).toEqual(["true", true]);
    expect(more("card-bare").querySelector("iframe")).toBeNull();
    const css = readFileSync(new URL("../client/styles.css", import.meta.url), "utf8");
    expect(css).toContain(".cl-settings__card-more:not(:has(iframe)) { display: none }");
    expect(css).toContain(".cl-settings__card-more > div:not([data-open]) { height: 0; overflow: hidden; visibility: hidden }");
  });

  test("a card placed in another window is asked there, not in the Settings open here; once it is placed here, here", async () => {
    const approvals = fakeApprovals();
    const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
    const page = (here: string[]) => <TestLayer runtime={runtime}><SettingsCards here={here} /></TestLayer>;
    const view = render(page([]));
    await act(() => settle(10));
    act(() => approvals.set([card("card-new", { kind: "plugin-ok", issuedAt: Date.now() + 5 }), card("card-add", { subject: "device-add" })]));
    await act(() => settle(10));
    const asked = () => [...view.container.querySelectorAll("[data-moss-card]")].map((e) => e.getAttribute("data-moss-card"));
    expect(asked()).toEqual([]);
    view.rerender(page(["card-new", "card-add"]));
    await act(() => settle(10));
    expect(asked()).toEqual(["card-new", "card-add"]);
  });

  test("a plugin that brings others is asked on its card's whole page, with its boxes; Review turns any other plugin's card into it, in its place", async () => {
    const approvals = fakeApprovals([card("card-pack", { kind: "plugin-ok", boxes: true }), card("card-one", { kind: "plugin-ok", pluginId: "one" })]);
    const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
    const view = render(<TestLayer runtime={runtime}><SettingsCards only={["card-pack", "card-one"]} /></TestLayer>);
    await act(() => settle(10));
    const at = (id: string) => view.container.querySelector(`[data-moss-card="${id}"]`)!;
    const frames = (id: string) => [...at(id).querySelectorAll("iframe")].map((f) => f.getAttribute("data-moss-sealed"));
    const review = (id: string) => at(id).querySelector<HTMLElement>(".moss-card-review");
    expect([frames("card-pack"), review("card-pack")]).toEqual([["own"], null]);
    expect(frames("card-one")).toContain("button:approve");
    act(() => review("card-one")!.click());
    await act(() => settle(10));
    expect([frames("card-one"), review("card-one")]).toEqual([["own"], null]);
    const page = at("card-one").querySelector("iframe")!;
    act(() => { window.dispatchEvent(new MessageEvent("message", { data: { mossSealedSize: { height: 412 } }, source: page.contentWindow })); });
    expect([page.style.width, page.style.height, page.style.maxHeight]).toEqual(["100%", "412px", "calc(100vh - 64px)"]);
  });

  test("one question at a time: the newest, the one before it once that is answered; the one the person came for, until another comes", async () => {
    const now = Date.now(), plugin = (id: string, issuedAt: number) => card(id, { kind: "plugin-ok", issuedAt });
    const one = plugin("card-one", now - 60_000), two = plugin("card-two", now - 30_000);
    const approvals = fakeApprovals([one]);
    const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
    const page = (asked?: string) => <TestLayer runtime={runtime}><SettingsCards only={["card-one", "card-two", "card-three"]} {...(asked === undefined ? {} : { asked })} /></TestLayer>;
    const view = render(page());
    const asks = async () => { await act(() => settle(10)); return [...view.container.querySelectorAll("[data-moss-card]")].filter((e) => e.closest("[hidden]") === null).map((e) => e.getAttribute("data-moss-card")); };
    expect(await asks()).toEqual(["card-one"]);
    act(() => approvals.set([one, two]));
    expect(await asks()).toEqual(["card-two"]);
    view.rerender(page("card-one"));
    expect(await asks()).toEqual(["card-one"]);
    act(() => approvals.set([one, two, plugin("card-three", Date.now() + 60_000)]));
    expect(await asks()).toEqual(["card-three"]);
    act(() => approvals.set([two]));
    expect(await asks()).toEqual(["card-two"]);
  });

  test("the card whose row behind the bell was pressed is asked, however long it waited; an agent's never is", async () => {
    const approvals = fakeApprovals([card("card-old", { kind: "plugin-ok", issuedAt: Date.now() - 60_000 }), card("card-older", { kind: "plugin-ok", issuedAt: Date.now() - 90_000 }), card("card-tool", { kind: "tool", origin: "agent" })]);
    const runtime = runtimeWith({ spot: () => undefined, entries: [], component: () => undefined, api: () => fakeApi({}), core: () => fakeCore({}), approvals } as never);
    const shown = async (asked: string) => { const v = render(<TestLayer runtime={runtime}><SettingsCards asked={asked} /></TestLayer>); await act(() => settle(10)); const ids = [...v.container.querySelectorAll("[data-moss-card]")].map((e) => e.getAttribute("data-moss-card")); v.unmount(); return ids; };
    expect([await shown("card-old"), await shown("card-tool")]).toEqual([["card-old"], []]);
  });

  test("a removal says which one before what happens; what leaves everything as it is stands before the button that does it", async () => {
    const { approvals, view } = await mount();
    act(() => approvals.set([card("card-remove", { subject: "device-revoke" }), card("card-plugin", { subject: "plugin-remove" })]));
    await act(() => settle(10));
    const frames = (subject: string) => [...view.container.querySelectorAll(`[data-subject="${subject}"] iframe`)].map((f) => f.getAttribute("data-moss-sealed"));
    expect(frames("device-revoke")).toEqual(["field:title", "field:detail", "field:what", "field:reason", "button:deny", "button:approve"]);
    expect(frames("plugin-remove")).toEqual(["field:title", "field:source", "field:what", "field:detail", "field:reason", "button:deny", "button:approve"]);
  });
});
