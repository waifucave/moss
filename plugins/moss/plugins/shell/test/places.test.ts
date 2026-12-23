// Back and forward between the places of the window (places.ts), and the window's own keys.
import { describe, expect, test } from "bun:test";
import { windowKeyOf } from "../client/panel-keys";
import { NO_PLACES, placesOf, shown, step, went, type Place, type Places } from "../client/places";

const s = (session: string): Place => ({ route: "agent", params: { session } });
const page = (route: string, params: Record<string, string> = {}): Place => ({ route, params });
const walk = (...places: Place[]): Places => places.reduce(shown, NO_PLACES);
const names = (p: Places) => p.list.map((x) => x.params.session ?? x.route);
const all = () => true;

describe("the places of the window", () => {
  test("each place shown is noted once, and back and forward walk them", () => {
    let p = walk(page("start"), s("a"), s("b"), page("plugins"));
    expect(names(p)).toEqual(["start", "a", "b", "plugins"]);
    const back = step(p, -1, all)!;
    p = went(p, back, s("b"));
    expect([p.at, step(p, 1, all), step(p, -1, all)]).toEqual([2, 3, 1]);
    // From here somewhere else: what lay ahead is gone.
    p = shown(p, s("c"));
    expect(names(p)).toEqual(["start", "a", "b", "c"]);
    expect(step(p, 1, all)).toBeUndefined();
  });

  test("the same place again is no step, even when it is asked to show something else", () => {
    const p = walk(page("start"), page("start", { session: "a" }));
    expect(p).toEqual({ list: [page("start", { session: "a" })], at: 0 });
    expect(step(p, -1, all)).toBeUndefined();
  });

  test("Settings is a place over the one under it: closing it goes back, and forward opens it again", () => {
    const p = walk(s("a"), page("settings"), s("a"));
    expect(names(p)).toEqual(["a", "settings"]);
    expect([p.at, step(p, 1, all)]).toEqual([0, 1]);
    // Going there and back by hand is a way of its own.
    expect(names(walk(s("a"), s("b"), s("a")))).toEqual(["a", "b", "a"]);
  });

  test("a place that isn't there any more is passed over", () => {
    const p = walk(s("a"), s("gone"), s("b"));
    expect(step(p, -1, (x) => x.params.session !== "gone")).toBe(0);
    expect(step(walk(s("gone"), s("b")), -1, (x) => x.params.session !== "gone")).toBeUndefined();
    // Nor is the place shown, when only it stands on both sides of one that went.
    expect(step(walk(s("a"), s("gone"), s("a")), -1, (x) => x.params.session !== "gone")).toBeUndefined();
  });

  test("a step that landed elsewhere is noted as what it is, and only the last ones are kept", () => {
    expect(names(went(walk(s("a"), s("b")), 0, s("c")))).toEqual(["a", "b", "c"]);
    const many = walk(...Array.from({ length: 200 }, (_, i) => s(`s${i}`)));
    expect(many.list).toHaveLength(60);
    expect(names(many).at(-1)).toBe("s199");
  });

  test("what a reload gives back is taken only when it is one", () => {
    const p = walk(s("a"), s("b"));
    expect(placesOf(JSON.parse(JSON.stringify(p)))).toEqual(p);
    for (const bad of [null, undefined, 3, {}, { list: [], at: 0 }, { list: [{ route: 1 }], at: 0 }]) expect(placesOf(bad)).toEqual(NO_PLACES);
  });
});

describe("the window's keys", () => {
  const key = (k: string, more: object = {}) => ({ key: k, code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...more });
  test("⌘K, ⌘[ and ⌘] on a Mac, Ctrl elsewhere", () => {
    expect(windowKeyOf(key("k", { metaKey: true }), false, true)).toBe("search");
    expect(windowKeyOf(key("[", { metaKey: true }), false, true)).toBe("back");
    expect(windowKeyOf(key("]", { ctrlKey: true }), false, false)).toBe("forward");
    expect(windowKeyOf(key("k", { ctrlKey: true }), false, true)).toBeUndefined();
    expect(windowKeyOf(key("k", { metaKey: true, shiftKey: true }), false, true)).toBeUndefined();
  });
  test("a keyboard that writes no bracket there has them by their place", () => {
    expect(windowKeyOf(key("ü", { metaKey: true, code: "BracketLeft" }), false, true)).toBe("back");
    expect(windowKeyOf(key("p", { metaKey: true, code: "BracketLeft" }), false, true)).toBeUndefined();
  });
  test("a terminal keeps Ctrl+K and Ctrl+[ where Ctrl is the app's key", () => {
    expect(windowKeyOf(key("k", { ctrlKey: true }), true, false)).toBeUndefined();
    expect(windowKeyOf(key("[", { ctrlKey: true }), true, false)).toBeUndefined();
    expect(windowKeyOf(key("k", { metaKey: true }), true, true)).toBe("search");
  });
});
