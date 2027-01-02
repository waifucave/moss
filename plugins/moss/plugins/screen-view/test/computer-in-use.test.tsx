// The screen the working line closes round while a computer is used, and its page (client/work): every state a person sees, over a port of this file's own.
import "./setup";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import type { ScreenSources } from "../client/ScreenView";
import type { SessionHooks, SessionView } from "../client/session";
import { SessionAtComputer } from "../client/work/ComputerInUse";
import { pictureOf, workPort } from "../client/work/port";
import { useWork, useWorkPicture, type Work, type Worker, type WorkPort } from "../client/work/work";

afterEach(cleanup);
const S = { session: "s_1" }, DISPLAY = { id: 1, x: 0, y: 0, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2, main: true };
const NOTES: Work = { ...S, computer: "Studio", on: "app", app: "Notes", doing: "Writing the packing list" };
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

/** The engine as the window hears it, and the watched computer. */
function world(first?: Work, o: { takes?: boolean; watches?: boolean } = {}) {
  let list = first === undefined ? [] : [first];
  const fns = new Set<(e: Worker & { computer: string; now: Work | null }) => void>(), calls: string[] = [], pressed: string[] = [];
  let hooks: SessionHooks | undefined;
  const port: WorkPort = {
    works: async () => list,
    picture: async (_who, computer, after) => { calls.push(`picture of ${computer} after ${after}`); const n = list.find((w) => w.computer === computer)?.picture; return n === undefined || n === after ? undefined : { number: n, width: 1600, height: 1000, url: `data:image/jpeg;base64,AA${n}=` }; },
    changed: (fn) => { fns.add(fn); return () => fns.delete(fn); },
    take: async (who, computer, stream) => { calls.push(`take ${who.session ?? who.bot} ${computer} ${stream}`); return o.takes !== false; },
    giveBack: async (who, computer) => { calls.push(`give back ${who.session ?? who.bot} ${computer}`); return true; },
  };
  const viewer = {
    state: { phase: "live", relayed: false, stills: false }, setSound() {}, hide() {}, show() {}, releaseAll() {}, releaseButtons() {},
    down: (_b: number, x: number, y: number) => pressed.push(`down ${x} ${y}`), up() {}, move() {}, keyDown: (code: string) => { pressed.push(code); return true; }, keyUp: () => true,
  } as unknown as SessionView["viewer"];
  const sources: ScreenSources = {
    computers: async () => [],
    start: async (computer, display, h, main) => { hooks = h; calls.push(`watch ${computer} ${display?.id ?? (main ? "main" : "none")}`); return o.watches === false ? { ok: false, why: "away" } : { ok: true, display: DISPLAY, view: { viewer, session: "sr_1", stream: "sc_9", close: async () => { calls.push("watch ended"); } } }; },
  };
  const say = async (now: Work | null, computer = "Studio", who: Worker = S) => { list = [...list.filter((w) => w.computer !== computer), ...(now === null ? [] : [now])]; await act(async () => { for (const fn of fns) fn({ ...who, computer, now }); }); await settle(); };
  return { port, sources, calls, pressed, say, ends: async () => { await act(async () => { hooks!.onState!({ phase: "ended", relayed: false, stills: false } as never); }); await settle(); } };
}
const shown = async (w: ReturnType<typeof world>, name = "MOSS Code") => { const r = render(<SessionAtComputer port={w.port} sources={w.sources} session="s_1" name={name} />); await settle(); return r; };
const card = () => document.querySelector<HTMLElement>("[data-computer-card]");
/** Who uses which computer, as it is read out: it isn't written. */
const reads = () => card()!.getAttribute("aria-label")!.replace(/\. Open its screen$/, "");
/** What stands on the line of its own: nothing but who has control. */
const line = () => document.querySelector(".cl-use-end")!.textContent;
const view = () => document.querySelector(".cl-use-bubble__view img");
const closes = () => document.querySelector(".cl-use-end")!.getAttribute("data-closes-round");
const page = () => document.querySelector<HTMLElement>("[data-computer-page]");
const button = () => page()!.querySelector<HTMLButtonElement>(".cl-use-screen__take");
const open = async () => { await act(async () => { fireEvent.click(card()!); }); await settle(); };
const press = async () => { await act(async () => { fireEvent.click(button()!); }); await settle(); };

describe("the bubble", () => {
  test("nothing until the agent uses a computer; then the line alone, without a rim, round the picture once there is one, and nothing when it is done", async () => {
    const w = world();
    await shown(w);
    expect(card()).toBeNull();
    await w.say(NOTES);
    expect([reads(), line(), closes(), view()]).toEqual(["MOSS Code is using Studio", "", "plain", null]);
    await w.say({ ...NOTES, picture: 3 });
    expect([reads(), line(), closes(), view()!.getAttribute("src")]).toEqual(["MOSS Code is using Studio", "", "rim", "data:image/jpeg;base64,AA3="]);
    await w.say(null);
    expect(card()).toBeNull();
  });

  test("the line names no environment; while somebody has control it says who", async () => {
    const w = world({ ...NOTES, picture: 3 });
    await shown(w);
    for (const [now, words] of [[{}, ""], [{ taken: { mine: true, by: "Mac" } }, "You have control of Studio"], [{ taken: { by: "iPad" } }, "Your iPad has control of Studio"]] as [Partial<Work>, string][]) {
      await w.say({ ...NOTES, picture: 3, ...now });
      expect(line()).toBe(words);
    }
  });

  test("how it is read: the computer by its name, your computer on that one itself, a browser of its own, and who has it", async () => {
    const w = world(NOTES), words = async (now: Partial<Work>) => { await w.say({ ...NOTES, ...now }); return reads(); };
    await shown(w, "Ember");
    expect(await words({})).toBe("Ember is using Studio");
    expect(await words({ here: true })).toBe("Ember is using your computer");
    expect(await words({ on: "browser" })).toBe("Ember is using a browser");
    expect(await words({ taken: { mine: true, by: "Mac" } })).toBe("You have control of Studio");
    expect(await words({ taken: { by: "iPad" } })).toBe("Your iPad has control of Studio");
    expect(await words({ taken: {} })).toBe("Another of your devices has control of Studio");
  });

  test("another session's computer is not shown here", async () => {
    const w = world();
    await shown(w);
    await w.say({ ...NOTES, session: "s_2" }, "Studio", { session: "s_2" });
    expect(card()).toBeNull();
  });

  test("at work on two computers it shows the one it began with until that is over, then the other", async () => {
    const w = world(NOTES);
    await shown(w);
    await w.say({ ...NOTES, computer: "Attic" }, "Attic");
    expect(reads()).toBe("MOSS Code is using Studio");
    await w.say(null);
    expect(reads()).toBe("MOSS Code is using Attic");
  });

  test("a picture that can't be had leaves the line alone", async () => {
    const w = world({ ...NOTES, picture: 3 });
    w.port.picture = async () => { throw new Error("away"); };
    await shown(w);
    expect([reads(), closes(), view()]).toEqual(["MOSS Code is using Studio", "plain", null]);
  });

  test("two places that show the same use share one picture, asked for once", async () => {
    const w = world({ ...NOTES, picture: 3 }), Place = () => { const work = useWork(w.port, S); return <img alt="" src={useWorkPicture(w.port, work)?.url} />; };
    const r = render(<><Place /><Place /></>);
    await settle();
    await w.say({ ...NOTES, picture: 4 });
    expect([...r.container.querySelectorAll("img")].map((i) => i.getAttribute("src"))).toEqual(["data:image/jpeg;base64,AA4=", "data:image/jpeg;base64,AA4="]);
    expect(w.calls).toEqual(["picture of Studio after 0", "picture of Studio after 3"]);
  });

  test("no picture is asked for while the window isn't seen; seen again, the newest alone", async () => {
    const w = world({ ...NOTES, picture: 3 }), root = document.documentElement;
    await shown(w);
    try {
      root.setAttribute("data-moss-paused", "");
      for (const picture of [4, 5, 6]) await w.say({ ...NOTES, picture });
      expect(w.calls).toEqual(["picture of Studio after 0"]);
      root.removeAttribute("data-moss-paused");
      await act(async () => { document.dispatchEvent(new Event("moss:visibilitychange")); });
      await settle();
      expect(w.calls).toEqual(["picture of Studio after 0", "picture of Studio after 3"]);
      expect(view()!.getAttribute("src")).toBe("data:image/jpeg;base64,AA6=");
    } finally { root.removeAttribute("data-moss-paused"); }
  });

  test("a read of the list that fails keeps what is shown; an answer without it, or an engine that is gone, ends it", async () => {
    const read = async (answer: () => Promise<unknown>) => workPort({ call: answer, on: () => () => {} }).works();
    expect([await read(async () => { throw new Error("no answer in 10 s"); }), await read(async () => { throw new Error("MOSS Code isn't running"); }), await read(async () => ({ list: [NOTES] }))]).toEqual([undefined, [], [NOTES]]);
    const w = world(NOTES), every = globalThis.setInterval;
    let again = (): void => {};
    globalThis.setInterval = ((fn: () => void) => { again = fn; return 0; }) as never;
    try {
      await shown(w);
      for (const [answer, there] of [[undefined, true], [[], false]] as const) {
        w.port.works = async () => answer as Work[] | undefined;
        await act(async () => { again(); });
        await settle();
        expect(card() !== null).toBe(there);
      }
    } finally { globalThis.setInterval = every; }
  });

  test("only the pixels of a JPEG are drawn from an answer", () => {
    expect(pictureOf({ number: 1, width: 10, height: 5, data: "AAA=" })?.url).toBe("data:image/jpeg;base64,AAA=");
    for (const bad of [undefined, {}, { number: 1, width: 0, height: 5, data: "AAA=" }, { number: 1, width: 10, height: 5, data: "x\" onerror=" }]) expect(pictureOf(bad)).toBeUndefined();
  });
});

describe("its page", () => {
  test("a press opens it: whose screen, what it does, Take over; the cross and Escape close it, and the focus is on the card again", async () => {
    const w = world({ ...NOTES, picture: 3 });
    await shown(w);
    await open();
    expect([page()!.querySelector("h2")!.textContent, page()!.querySelector("[data-screen-doing]")!.textContent, button()!.textContent]).toEqual(["MOSS Code's screen", "Writing the packing list", "Take over"]);
    fireEvent.click(page()!.querySelector("[data-screen-close]")!);
    expect(page()).toBeNull();
    expect(document.activeElement).toBe(card());
    await open();
    fireEvent.keyDown(page()!.querySelector("[data-screen-close]")!, { key: "Escape" });
    expect(page()).toBeNull();
  });

  test("Take over: the screen is watched, then taken, and only then does a press go there; Give back ends both", async () => {
    const w = world({ ...NOTES, picture: 3 });
    await shown(w);
    await open();
    await press();
    expect(w.calls.filter((c) => !c.startsWith("picture"))).toEqual(["watch Studio main", "take s_1 Studio sc_9"]);
    expect([button()!.textContent, page()!.querySelector("[data-screen-doing]")!.textContent]).toEqual(["Give back", "MOSS Code waits until you give it back"]);
    const view = page()!.querySelector<HTMLElement>("[data-screen-view]")!;
    view.getBoundingClientRect = () => ({ left: 0, top: 0, width: 720, height: 450 }) as DOMRect;
    fireEvent.pointerDown(view, { button: 0, clientX: 72, clientY: 45, pointerId: 1 });
    expect(w.pressed).toEqual(["down 144 90"]);
    await press();
    expect(w.calls.slice(-2).sort()).toEqual(["give back s_1 Studio", "watch ended"]);
    expect(button()!.textContent).toBe("Take over");
  });

  test("the screen in hand can be given back whatever the agent goes on with, and it is the one shown when it works on two computers", async () => {
    const w = world({ ...NOTES, picture: 3 });
    await shown(w);
    await open();
    await press();
    await w.say({ ...S, computer: "Attic", on: "app", app: "Mail" }, "Attic");
    await w.say({ ...S, computer: "Studio", on: "browser", tab: "t_7" });
    expect(button()!.textContent).toBe("Give back");
    await press();
    expect(w.calls).toContain("give back s_1 Studio");
    await w.say({ ...S, computer: "Attic", on: "app", app: "Mail", taken: { mine: true, by: "Mac" } }, "Attic");
    expect(reads()).toBe("You have control of Attic");
  });

  test("a take that is refused sends nothing there, says so under the picture and can be pressed again", async () => {
    const w = world({ ...NOTES, picture: 3 }, { takes: false });
    await shown(w);
    await open();
    await press();
    expect([page()!.querySelector("[data-screen-view]"), page()!.querySelector("[data-screen-doing]")!.textContent, button()!.textContent]).toEqual([null, "The screen can't be taken over right now", "Take over"]);
    expect(w.calls).toContain("watch ended");
  });

  test("the watch ends by itself, or the page is closed with the screen in hand: it is given back", async () => {
    const w = world({ ...NOTES, picture: 3 });
    await shown(w);
    await open();
    await press();
    await w.ends();
    expect([button()!.textContent, w.calls.filter((c) => c.startsWith("give back")).length]).toEqual(["Take over", 1]);
    await press();
    fireEvent.click(page()!.querySelector("[data-screen-close]")!);
    await settle();
    expect(w.calls.filter((c) => c.startsWith("give back")).length).toBe(2);
  });

  test("on the computer it works on, in a browser of its own, and while another device has it, there is no button", async () => {
    const w = world({ ...NOTES, here: true });
    await shown(w);
    await open();
    expect(button()).toBeNull();
    await w.say({ ...NOTES, on: "browser" });
    expect(button()).toBeNull();
    await w.say({ ...NOTES, taken: { by: "iPad" } });
    expect([button(), page()!.querySelector("[data-screen-doing]")!.textContent]).toEqual([null, "Your iPad has control of Studio"]);
  });

  test("the agent done, the page closes with the card", async () => {
    const w = world(NOTES);
    await shown(w);
    await open();
    await w.say(null);
    expect([page(), card()]).toEqual([null, null]);
  });
});
