// MOSS's side panel lets the person take a bot's browser tab over (the owner's ruling of 2026-12-10), under happy-dom with a fake
// bridge (no engine, no main process, no window): the picture of the tab takes the person's press, wheel, keys and typed text as the
// tab's own input in the tab's pixels, taking it holds it, "Give back" lets it go and a move after that sends nothing until the
// next press. A picture that is not a tab, and a main that serves no take-over port, stay watch only.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import type { TabInputEvent } from "@waifucave/moss-protocol";
import type { BotRow, PictureRow } from "../src/shared/view";
import type { TabTakeOver, TakeOverTab } from "../src/window/panel/takeover";
import type { Work, WorkPort } from "../../../plugins/moss/plugins/screen-view/client/work/work";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

const { act, render, fireEvent, cleanup } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { SidePanel } = await import("../src/window/panel/SidePanel");
afterEach(() => cleanup());

const BOT = { id: "juniper", name: "Juniper", mood: "idle", unread: false } as BotRow;
const PICTURE: PictureRow = { id: "pic1", publisher: "moss/browser", publisherName: "MOSS Browser", width: 1280, height: 800, screen: false };
const settle = async (ms = 20): Promise<void> => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };

/** A fake take-over port: the tab behind the picture, every input and give-back it was given, and a way to say what the engine says. */
function fakePort(tab: TakeOverTab | undefined, giveBackOk = true) {
  const inputs: { tab: string; events: readonly TabInputEvent[] }[] = [];
  const gave: string[] = [];
  const listeners = new Set<(tab: string, held: boolean) => void>();
  const port: TabTakeOver = {
    tab: async () => tab,
    onHeld: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    input: (t, events) => { inputs.push({ tab: t, events }); },
    giveBack: async (t) => { gave.push(t); return giveBackOk; },
  };
  return { port, inputs, gave, engineSays: (t: string, held: boolean) => { for (const l of listeners) l(t, held); } };
}

function install(port: TabTakeOver | undefined, pictures: PictureRow[] = [PICTURE]) {
  const said: string[] = [];
  const frames: ((f: { id: string; seq: number; url: string }) => void)[] = [];
  (window as unknown as { moss: unknown }).moss = {
    pictures: async () => pictures, openPicture: async () => true, closePicture: () => {}, onPictureFrame: (fn: (f: { id: string; seq: number; url: string }) => void) => { frames.push(fn); return () => {}; },
    routines: async () => ({ rows: [], away: [] }), routineStarts: async () => undefined, connectPart: async () => ({ ok: false, why: "no" }), routineInstructions: async () => ({ ok: false, why: "no" }), runRoutine: async () => ({ ok: false, why: "no" }), editRoutine: async () => ({ ok: false, why: "no" }),
    pictureInput: (k: string) => { said.push(k); },
    ...(port !== undefined ? { takeOver: port } : {}),
  };
  return { said, frames };
}

async function panel() {
  const r = render(h(SidePanel, { bot: BOT, onClose: () => {} }));
  await settle(30);
  return r;
}

/** The picture drawn 640 by 400 at the page's origin: the tab's pixels are twice the page's. */
function sized(el: Element): void {
  (el as HTMLElement).getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 400, right: 640, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}
/** A wheel turn at a point: happy-dom's WheelEvent drops the pointer's position, so a mouse event carries it and the wheel's deltas are put on it. */
const wheelAt = (x: number, y: number, deltaY: number): MouseEvent => Object.assign(new MouseEvent("wheel", { bubbles: true, cancelable: true, clientX: x, clientY: y }), { deltaX: 0, deltaY, deltaMode: 0 });
const pointer = (el: Element, type: string, x: number, y: number, extra: Record<string, unknown> = {}): void => {
  act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, detail: 1, ...extra })); });
};

describe("taking a bot's browser tab over from the side panel", () => {
  test("a press takes it, its input goes to the tab in the tab's pixels, and the panel says the person has it", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: false });
    install(t.port);
    const r = await panel();
    const screen = r.container.querySelector("[data-take-over]")!;
    expect(screen).not.toBeNull();
    expect(r.container.querySelector("[data-watch-only]")).toBeNull();
    expect(screen.getAttribute("data-held")).toBe("false");
    expect(r.container.querySelector("[data-take]")?.textContent).toBe("Take over");
    expect(r.container.querySelector("[data-give-back]")).toBeNull();
    sized(screen);

    // A hover and a wheel turn before the person has the tab send nothing (the wheel is the panel's own scroll).
    pointer(screen, "pointermove", 100, 100);
    const early = wheelAt(100, 100, 50);
    act(() => { screen.dispatchEvent(early); });
    expect(early.defaultPrevented).toBe(false);
    expect(t.inputs).toEqual([]);
    pointer(screen, "pointerdown", 320, 200);
    expect(t.inputs).toEqual([{ tab: "tab_1", events: [{ kind: "mouse", type: "down", x: 640, y: 400, button: "left", clicks: 1 }] }]);
    expect(screen.getAttribute("data-held")).toBe("true");
    expect(r.container.querySelector("[data-screen-doing]")?.textContent).toBe("Juniper waits until you give it back");
    pointer(screen, "pointerup", 320, 200);
    expect(t.inputs.at(-1)).toEqual({ tab: "tab_1", events: [{ kind: "mouse", type: "up", x: 640, y: 400, button: "left", clicks: 1 }] });
    r.unmount();
  });

  test("the wheel, keys and typed text go to the tab once the person has it; the wheel doesn't scroll the page behind", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: true });
    install(t.port);
    const r = await panel();
    const screen = r.container.querySelector("[data-take-over]")!;
    sized(screen);
    const wheel = wheelAt(160, 100, 120);
    act(() => { screen.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(t.inputs.at(-1)).toEqual({ tab: "tab_1", events: [{ kind: "wheel", x: 320, y: 200, dx: 0, dy: -120 }] });
    const keys = r.container.querySelector("[data-take-over-keys]") as HTMLTextAreaElement;
    fireEvent.keyDown(keys, { key: "h" });
    expect(t.inputs.at(-1)!.events).toEqual([{ kind: "key", type: "down", key: "h" }, { kind: "key", type: "char", key: "h" }]);
    fireEvent.keyUp(keys, { key: "h" });
    expect(t.inputs.at(-1)!.events).toEqual([{ kind: "key", type: "up", key: "h" }]);
    fireEvent.keyDown(keys, { key: "Enter" });
    expect(t.inputs.at(-1)!.events).toEqual([{ kind: "key", type: "down", key: "Enter" }]);
    // An IME: nothing goes while it composes; what it commits goes as text.
    fireEvent.compositionStart(keys);
    fireEvent.keyDown(keys, { key: "n", isComposing: true });
    const count = t.inputs.length;
    // (happy-dom's CompositionEvent drops `data`, so it is put on a plain event of that type.)
    act(() => { keys.dispatchEvent(Object.assign(new Event("compositionend", { bubbles: true }), { data: "日本" })); });
    expect(t.inputs.length).toBe(count + 1);
    expect(t.inputs.at(-1)!.events).toEqual([{ kind: "ime", text: "日本" }]);
    // Paste is the page's own clipboard, which stays with the person's: nothing goes.
    const before = t.inputs.length;
    fireEvent.paste(keys);
    expect(t.inputs.length).toBe(before);
    r.unmount();
  });

  test("Give back lets it go; a move afterwards sends nothing, the next press takes it again", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: false });
    install(t.port);
    const r = await panel();
    const screen = r.container.querySelector("[data-take-over]")!;
    sized(screen);
    pointer(screen, "pointerdown", 10, 10);
    pointer(screen, "pointerup", 10, 10);
    const give = r.container.querySelector("[data-give-back]") as HTMLButtonElement;
    expect(give.textContent).toBe("Give back");
    await act(async () => { fireEvent.click(give); await Promise.resolve(); });
    await settle();
    expect(t.gave).toEqual(["tab_1"]);
    expect(screen.getAttribute("data-held")).toBe("false");
    expect(r.container.querySelector("[data-give-back]")).toBeNull();
    const sent = t.inputs.length;
    pointer(screen, "pointermove", 50, 50);
    pointer(screen, "pointerup", 50, 50);
    expect(t.inputs.length).toBe(sent);
    // Keys typed in the field after the give-back go nowhere either.
    fireEvent.keyDown(r.container.querySelector("[data-take-over-keys]")!, { key: "x" });
    expect(t.inputs.length).toBe(sent);
    pointer(screen, "pointerdown", 50, 50);
    expect(t.inputs.length).toBe(sent + 1);
    expect(screen.getAttribute("data-held")).toBe("true");
    r.unmount();
  });

  test("Take over: the tab is the person's before anything is pressed on the page, and nothing is typed there; the button is Give back then", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: false });
    install(t.port);
    const r = await panel();
    act(() => { fireEvent.click(r.container.querySelector("[data-take]")!); });
    expect(t.inputs.flatMap((i) => i.events)).toEqual([{ kind: "ime", text: "" }]);
    act(() => t.engineSays("tab_1", true));
    expect([r.container.querySelector("[data-take]"), r.container.querySelector("[data-give-back]")?.textContent, r.container.querySelector("[data-screen-doing]")?.textContent]).toEqual([null, "Give back", "Juniper waits until you give it back"]);
    r.unmount();
  });

  test("a give-back the engine refuses says so and keeps the tab; the engine's word that the tab is free (the view hid it) shows at once", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: true }, false);
    install(t.port);
    const r = await panel();
    const screen = r.container.querySelector("[data-take-over]")!;
    await act(async () => { fireEvent.click(r.container.querySelector("[data-give-back]")!); await Promise.resolve(); });
    await settle();
    expect(screen.getAttribute("data-held")).toBe("true");
    expect(r.container.querySelector("[data-screen-doing]")?.textContent).toBe("Juniper's tab wasn't given back. Try again.");
    act(() => t.engineSays("other_tab", false));
    expect(screen.getAttribute("data-held")).toBe("true");
    act(() => t.engineSays("tab_1", false));
    expect(screen.getAttribute("data-held")).toBe("false");
    act(() => t.engineSays("tab_1", true));
    expect(screen.getAttribute("data-held")).toBe("true");
    r.unmount();
  });

  test("a picture that is not a browser tab, or a main with no take-over port, stays watch only with nothing to focus", async () => {
    for (const port of [fakePort(undefined).port, undefined]) {
      const { said } = install(port);
      const r = await panel();
      expect(r.container.querySelector("[data-take-over]")).toBeNull();
      const view = r.container.querySelector("[data-watch-only]")!;
      expect(view).not.toBeNull();
      expect(r.container.querySelector(".screen")!.querySelectorAll("button, input, textarea, select, a, iframe, webview, [tabindex], [contenteditable]").length).toBe(0);
      fireEvent.pointerDown(view);
      expect(said).toEqual(["pointer"]);
      r.unmount();
    }
  });
});

test("the shared top row opens two reply documents, switches, closes and yields the full area to a card", async () => {
  install(undefined);
  const props = { bot: BOT, onClose: () => {}, files: [
    { name: "Budget.xlsx", kind: "file" as const, seq: 4, n: 1 },
    { name: "Forecast.xlsx", kind: "file" as const, seq: 4, n: 2 },
  ] };
  const r = render(h(SidePanel, props));
  await settle();
  const press = (selector: string) => fireEvent.click(r.container.querySelector(selector)!);
  for (const n of [1, 2]) {
    press(".cl-panel-tabs__new");
    expect(r.container.querySelector("[data-panel-option=memory]")).toBeTruthy();
    press(`[data-panel-option=reply-4-${n}]`);
  }
  expect(r.container.querySelector("[data-panel-tab=reply-4-1]")?.textContent).toContain("Budget.xlsx");
  expect(r.container.querySelector("[data-view=reply-4-1]")?.hasAttribute("hidden")).toBe(true);
  press("[data-panel-tab=reply-4-1] [role=tab]");
  expect(r.container.querySelector("[data-view=reply-4-1]")?.hasAttribute("hidden")).toBe(false);
  press("[data-panel-tab=reply-4-2] .cl-tab__close");
  expect(r.container.querySelector("[data-view=reply-4-2]")).toBeNull();
  press("[data-panel-expand]");
  expect(r.container.querySelector(".bot-tabs")?.hasAttribute("data-full")).toBe(true);
  r.rerender(h(SidePanel, { ...props, blocked: true }));
  expect(r.container.querySelector(".bot-tabs")?.hasAttribute("data-full")).toBe(false);
  expect(r.container.querySelector("[data-panel-expand]")?.hasAttribute("disabled")).toBe(true);
});

describe("the bot at a computer", () => {
  type Hears = Parameters<WorkPort["changed"]>[0];
  const NOTES = { bot: "juniper", computer: "Studio", on: "app", app: "Notes", doing: "Writing the packing list", picture: 2 } as const;
  const withWork = (now: Work | null) => {
    const { said } = install(undefined);
    let list = now === null ? [] : [now];
    const hears = new Set<Hears>(), calls: string[] = [];
    (window as unknown as { moss: { work: WorkPort } }).moss.work = {
      works: async () => list, picture: async () => ({ number: 2, width: 1600, height: 1000, url: "data:image/jpeg;base64,AAA=" }), changed: (fn) => { hears.add(fn); return () => hears.delete(fn); },
      take: async (_w, computer, stream) => { calls.push(`take ${computer} ${stream}`); return true; }, giveBack: async (_w, computer) => { calls.push(`give back ${computer}`); return true; },
    };
    return { said, calls, say: (next: Work | null) => act(async () => { list = next === null ? [] : [next]; for (const fn of hears) fn({ bot: "juniper", computer: "Studio", now: next }); await Promise.resolve(); }) };
  };

  test("a page the person has in hand stays with its Give back when the bot opens another one meanwhile", async () => {
    const t = fakePort({ tab: "tab_1", title: "Cart", held: true }), pictures = [PICTURE];
    install(t.port, pictures);
    const now: Work = { bot: "juniper", computer: "Studio", here: true, on: "browser", tab: "tab_1", taken: { mine: true, by: "Mac" } };
    (window as unknown as { moss: { work: WorkPort } }).moss.work = { works: async () => [now], picture: async () => undefined, changed: () => () => {}, take: async () => false, giveBack: async () => false };
    const r = await panel();
    await settle();
    expect(r.container.querySelector(".screen")?.getAttribute("data-picture")).toBe("pic1");
    // The list is read again as the bot moves on, with its newer page first.
    (window as unknown as { moss: { pictures: () => Promise<PictureRow[]> } }).moss.pictures = async () => [{ ...PICTURE, id: "pic2" }, PICTURE];
    r.rerender(h(SidePanel, { bot: { ...BOT, mood: "working", tool: "Browser" } as BotRow, onClose: () => {} }));
    await settle(30);
    expect([r.container.querySelector(".screen")?.getAttribute("data-picture"), r.container.querySelector("[data-give-back]")?.textContent]).toEqual(["pic1", "Give back"]);
    r.unmount();
  });

  test("its Screen page is headed by its own picture and what it does, with no \"Live\"; on another environment with none of its screens here there is no button", async () => {
    const w = withWork({ ...NOTES });
    const r = await panel();
    await settle();
    expect(r.container.querySelector(".cl-use-screen__view img")?.getAttribute("src")).toBe("data:image/jpeg;base64,AAA=");
    expect(r.container.querySelector("[data-screen-doing]")?.textContent).toBe("Writing the packing list");
    expect(r.container.querySelector(".cl-use-screen__take")).toBeNull();
    expect(r.container.textContent).not.toContain("Live");
    await w.say({ ...NOTES, taken: { by: "iPad" } });
    expect(r.container.querySelector("[data-screen-doing]")?.textContent).toBe("Your iPad has control of Studio");
    // It is done there: the page is as it was before, and the picture is gone.
    await w.say(null);
    expect([r.container.querySelector("[data-agent-screen]"), r.container.querySelector("img[src^='data:image/jpeg']")]).toEqual([null, null]);
    r.unmount();
  });
});
