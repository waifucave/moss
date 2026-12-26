// The side panel's tab model: opening, fronting, closing, reordering and what a kept value may be.
import { describe, expect, test } from "bun:test";
import { EMPTY_TABS, adoptPages, agentShows, clearAsk, closeOptions, closeTab, cycle, dropPages, front, frontTab, fromKinds, keepKinds, kindInFront, kindsOpen, openTab, reorder, sanitize, taken, setFull, setPage, setShown, showOptions, tabToClose, type PanelTabs } from "../client/panel-tabs";

const ids = (s: PanelTabs) => s.tabs.map((t) => t.id);

describe("what the session's agent shows", () => {
  const rest = openTab(openTab(EMPTY_TABS, "files"), "diff");

  test("one rule for every kind: beside the tab in front, with a sign, that one as it was; to the front only when told to", () => {
    for (const what of [{ kind: "browser", address: "https://example.com/" }, { kind: "terminal", terminal: "tab_1" }, { kind: "tasks" }, { kind: "files", content: "home/Studio/a.ts" }, { kind: "a-later-kind" }]) {
      const s = front(what.kind === "files" ? openTab(EMPTY_TABS, "diff") : rest, what.kind === "files" ? "diff" : "files");
      const a = agentShows(s, what, false);
      const { kind, content, ...own } = what as { kind: string; content?: string };
      expect([a.made, a.tabs.front, a.tabs.tabs.findIndex((t) => t.id === a.tab)]).toEqual([true, s.front, 1]);
      expect(a.tabs.tabs[1]).toEqual({ id: a.tab, kind, ...own, ...(content === undefined ? {} : { wants: content }), news: true });
      const seen = front(a.tabs, a.tab);
      expect(seen.tabs[1]!.news).toBeUndefined();
      const straight = agentShows(s, what, true);
      expect([straight.tabs.front, straight.tabs.tabs[1]!.news]).toEqual([straight.tab, undefined]);
    }
  });

  test("a tab it has already gets the sign alone; in front already there is none, but for something new to show in it", () => {
    const paged = setPage(openTab(rest, "browser", { fresh: true, address: "https://example.com/" }), "browser:1", "p1");
    const again = agentShows(front(paged, "files"), { kind: "browser", page: "p1", address: "https://example.com/" }, false);
    expect([again.made, ids(again.tabs), again.tabs.tabs.find((t) => t.page === "p1")!.news]).toEqual([false, ids(paged), true]);
    expect(agentShows(paged, { kind: "browser", page: "p1", address: "https://example.com/" }, false).tabs.tabs.some((t) => t.news === true)).toBe(false);
    // The person reads in the file tab: the other file waits on it.
    const reading = agentShows(front(rest, "files"), { kind: "files", content: "home/Studio/b.ts" }, false);
    expect(reading.tabs.tabs[0]).toEqual({ id: "files", kind: "files", wants: "home/Studio/b.ts", news: true });
    const pressed = front(reading.tabs, "files");
    expect(pressed.tabs[0]).toEqual({ id: "files", kind: "files", wants: "home/Studio/b.ts" });
    expect(taken(pressed, "files").tabs[0]).toEqual({ id: "files", kind: "files" });
    // Kept over a reload.
    expect(sanitize(JSON.parse(JSON.stringify(reading.tabs))).tabs[0]).toEqual({ id: "files", kind: "files", wants: "home/Studio/b.ts", news: true });
  });
});

describe("opening", () => {
  test("the first tab shows the panel and is in front", () => {
    const s = openTab(EMPTY_TABS, "files");
    expect(ids(s)).toEqual(["files"]);
    expect(s.front).toBe("files");
    expect(s.shown).toBe(true);
  });

  test("a new tab opens right of the front one", () => {
    let s = openTab(EMPTY_TABS, "terminal");
    s = openTab(s, "files");
    s = front(s, "terminal");
    s = openTab(s, "diff");
    expect(ids(s)).toEqual(["terminal", "diff", "files"]);
    expect(s.front).toBe("diff");
  });

  test("from the options page a new tab goes at the end", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "files");
    s = showOptions(s);
    s = openTab(s, "diff");
    expect(ids(s)).toEqual(["terminal", "files", "diff"]);
  });

  test("a tab opened from the options page (the row's +) goes right of the tab the page came from", () => {
    let s = openTab(openTab(openTab(EMPTY_TABS, "a"), "b"), "c");
    s = front(s, "a");
    s = showOptions(s);
    expect(s.front).toBeNull();
    s = openTab(s, "d");
    expect(ids(s)).toEqual(["a", "d", "b", "c"]);
    expect(s.anchor).toBeUndefined();
    // Pressing + twice keeps the first place.
    s = showOptions(showOptions(front(s, "b")));
    expect(openTab(s, "e").tabs.map((t) => t.id)).toEqual(["a", "d", "b", "e", "c"]);
  });

  test("a kind with one tab fronts it instead of opening a second", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "files");
    s = openTab(s, "terminal");
    expect(ids(s)).toEqual(["terminal", "files"]);
    expect(s.front).toBe("terminal");
  });

  test("a shortcut shows a hidden panel and fronts its tab", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "files");
    s = setShown(s, false);
    s = openTab(s, "terminal");
    expect(s.shown).toBe(true);
    expect(s.front).toBe("terminal");
  });

  test("browser pages: each opens its own tab, a shortcut fronts the nearest, a page already shown is fronted", () => {
    let s = openTab(EMPTY_TABS, "browser", { page: "p1" });
    s = openTab(s, "files");
    s = openTab(s, "browser", { fresh: true });
    expect(s.tabs.map((t) => t.kind)).toEqual(["browser", "files", "browser"]);
    expect(new Set(ids(s)).size).toBe(3);
    s = front(s, "files");
    s = openTab(s, "browser");
    expect(s.tabs).toHaveLength(3);
    expect(frontTab(s)?.kind).toBe("browser");
    s = openTab(s, "browser", { page: "p1" });
    expect(s.tabs).toHaveLength(3);
    expect(frontTab(s)?.page).toBe("p1");
  });
});

describe("several terminals", () => {
  test("each press of the options page's Terminal opens another terminal, the first plain and the rest numbered; the shortcut fronts the last one used", () => {
    let s = openTab(EMPTY_TABS, "terminal");
    s = openTab(s, "terminal", { fresh: true });
    s = openTab(s, "terminal", { fresh: true });
    expect(ids(s)[0]).toBe("terminal");
    expect(new Set(ids(s)).size).toBe(3);
    expect(s.tabs.every((t) => t.kind === "terminal")).toBe(true);
    const first = s.tabs[0]!.id;
    s = openTab(openTab(front(s, first), "files"), "terminal");
    // Files is in front: the shortcut brings back the terminal that was in front last.
    expect(frontTab(s)?.id).toBe(first);
    s = openTab(s, "files");
    expect(s.tabs).toHaveLength(4);
  });

  test("closing the plain one leaves the others; opening again takes the plain id back", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "terminal", { fresh: true });
    s = closeTab(s, "terminal");
    expect(ids(s)).toHaveLength(1);
    s = openTab(s, "terminal", { fresh: true });
    expect(ids(s)).toContain("terminal");
  });

  test("the last used terminal survives a kept value", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "terminal", { fresh: true });
    s = front(s, "terminal");
    expect(sanitize(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(sanitize(JSON.parse(JSON.stringify(s))).last?.terminal).toBe("terminal");
  });
});

describe("a new browser tab and the address line's focus", () => {
  test("a person's new browser tab asks for the focus once; a bot's page, a page opened by address, a restored tab and other kinds do not", () => {
    const person = openTab(EMPTY_TABS, "browser", { person: true });
    expect(person.tabs[0]!.ask).toBe(true);
    expect(clearAsk(person, person.tabs[0]!.id).tabs[0]!.ask).toBeUndefined();
    expect(openTab(EMPTY_TABS, "browser").tabs[0]!.ask).toBeUndefined();
    expect(openTab(EMPTY_TABS, "browser", { person: true, page: "p" }).tabs[0]!.ask).toBeUndefined();
    expect(openTab(EMPTY_TABS, "files", { person: true }).tabs[0]!.ask).toBeUndefined();
    expect(adoptPages(EMPTY_TABS, ["p1"]).tabs[0]!.ask).toBeUndefined();
    // Restored from a kept value: never asks.
    expect(sanitize(JSON.parse(JSON.stringify(person))).tabs[0]!.ask).toBeUndefined();
    expect(fromKinds(["browser"]).tabs[0]!.ask).toBeUndefined();
  });
});

describe("closing", () => {
  const three = () => openTab(openTab(openTab(EMPTY_TABS, "terminal"), "diff"), "files");

  test("the front tab hands the front to its right neighbour", () => {
    let s = front(three(), "terminal");
    s = closeTab(s, "terminal");
    expect(s.front).toBe("diff");
  });

  test("the last tab in the row hands it to the left", () => {
    const s = closeTab(three(), "files");
    expect(ids(s)).toEqual(["terminal", "diff"]);
    expect(s.front).toBe("diff");
  });

  test("closing a tab that is not in front leaves the front alone", () => {
    const s = closeTab(three(), "terminal");
    expect(s.front).toBe("files");
  });

  test("closing the last tab shows the options page, the panel still open", () => {
    const s = closeTab(openTab(EMPTY_TABS, "files"), "files");
    expect(s.tabs).toEqual([]);
    expect(s.front).toBeNull();
    expect(s.shown).toBe(true);
  });

  test("an id no tab has changes nothing", () => {
    const s = three();
    expect(closeTab(s, "nope")).toBe(s);
  });

  test("tabToClose: the front tab when it is of the kind, else the last of the kind", () => {
    let s = openTab(EMPTY_TABS, "browser", { page: "a" });
    s = openTab(s, "browser", { fresh: true });
    s = openTab(s, "files");
    expect(tabToClose(s, "browser")?.id).toBe(s.tabs[1]!.id);
    s = front(s, s.tabs[0]!.id);
    expect(tabToClose(s, "browser")?.id).toBe(s.tabs[0]!.id);
    expect(tabToClose(s, "diff")).toBeUndefined();
  });
});

describe("the panel's visibility and the other moves", () => {
  test("hiding keeps the tabs and the front; showing brings them back", () => {
    const open = openTab(openTab(EMPTY_TABS, "terminal"), "files");
    const hidden = setShown(open, false);
    expect(hidden.shown).toBe(false);
    expect(ids(hidden)).toEqual(ids(open));
    expect(hidden.front).toBe(open.front);
    expect(setShown(hidden).shown).toBe(true);
  });

  test("kindInFront is true only while the panel shows that kind's tab in front", () => {
    let s = openTab(openTab(EMPTY_TABS, "terminal"), "files");
    expect(kindInFront(s, "files")).toBe(true);
    expect(kindInFront(s, "terminal")).toBe(false);
    s = setShown(s, false);
    expect(kindInFront(s, "files")).toBe(false);
  });

  test("reorder moves a tab to a place and clamps", () => {
    const s = openTab(openTab(openTab(EMPTY_TABS, "a"), "b"), "c");
    expect(ids(reorder(s, "c", 0))).toEqual(["c", "a", "b"]);
    expect(ids(reorder(s, "a", 9))).toEqual(["b", "c", "a"]);
    expect(reorder(s, "zz", 0)).toBe(s);
  });

  test("cycle wraps both ways, and from the options page starts at an end", () => {
    const s = front(openTab(openTab(openTab(EMPTY_TABS, "a"), "b"), "c"), "c");
    expect(cycle(s, 1).front).toBe("a");
    expect(cycle(s, -1).front).toBe("b");
    expect(cycle(showOptions(s), 1).front).toBe("a");
    expect(cycle(showOptions(s), -1).front).toBe("c");
    expect(cycle(EMPTY_TABS, 1)).toBe(EMPTY_TABS);
  });

  test("kindsOpen names each kind once", () => {
    let s = openTab(EMPTY_TABS, "browser", { page: "a" });
    s = openTab(s, "browser", { fresh: true });
    s = openTab(s, "files");
    expect(kindsOpen(s)).toEqual(["browser", "files"]);
  });

  test("keepKinds drops the tabs of a kind that no longer fits", () => {
    let s = openTab(openTab(openTab(EMPTY_TABS, "terminal"), "diff"), "files");
    s = keepKinds(s, (k) => k !== "files");
    expect(ids(s)).toEqual(["terminal", "diff"]);
    expect(s.front).toBe("diff");
  });
});

describe("browser pages", () => {
  test("pages the browser holds that no tab shows join the row's end, the front unchanged", () => {
    let s = openTab(EMPTY_TABS, "browser", { page: "a" });
    s = openTab(s, "files");
    const t = adoptPages(s, ["a", "b", "c"]);
    expect(t.tabs.map((x) => x.page)).toEqual(["a", undefined, "b", "c"]);
    expect(t.front).toBe("files");
    expect(adoptPages(t, ["a", "b", "c"])).toBe(t);
  });

  test("a tab whose page is gone closes; a tab with no page yet stays", () => {
    let s = openTab(EMPTY_TABS, "browser", { page: "a" });
    s = openTab(s, "browser", { fresh: true });
    const t = dropPages(s, ["zzz"]);
    expect(t.tabs.map((x) => x.page)).toEqual([undefined]);
  });

  test("a tab takes its page once", () => {
    const s = openTab(EMPTY_TABS, "browser");
    const id = s.tabs[0]!.id;
    expect(setPage(s, id, "p").tabs[0]!.page).toBe("p");
    expect(setPage(setPage(s, id, "p"), id, "p").tabs).toHaveLength(1);
  });
});

describe("what a kept value may be", () => {
  test("anything that is not the model gives the empty panel", () => {
    for (const v of [undefined, null, 3, "x", [], { tabs: "no" }]) expect(sanitize(v)).toEqual(EMPTY_TABS);
  });

  test("bad tabs go, a front that names no tab becomes the options page, the numbering stays ahead of the ids", () => {
    const s = sanitize({ tabs: [{ id: "files", kind: "files" }, { id: "files", kind: "files" }, { id: 3, kind: "x" }, { id: "browser:7", kind: "browser", page: "p" }, null], front: "ghost", shown: true, seq: 2 });
    expect(ids(s)).toEqual(["files", "browser:7"]);
    expect(s.front).toBeNull();
    expect(s.shown).toBe(true);
    expect(s.seq).toBe(7);
  });

  test("a sound value passes through", () => {
    const s = openTab(openTab(EMPTY_TABS, "browser", { page: "a" }), "files");
    expect(sanitize(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  test("fromKinds: one tab each in order, the last in front, the session column is not a tab", () => {
    const s = fromKinds(["session", "terminal", "files", "terminal"]);
    expect(ids(s)).toEqual(["terminal", "files"]);
    expect(s.front).toBe("files");
    expect(s.shown).toBe(true);
    expect(fromKinds(["session"])).toEqual(EMPTY_TABS);
  });
});

describe("the panel filling the area", () => {
  const shown = openTab(EMPTY_TABS, "files");

  test("a shown panel takes the whole area and gives it back, the tabs untouched", () => {
    const full = setFull(shown);
    expect(full.full).toBe(true);
    expect(ids(full)).toEqual(ids(shown));
    expect(full.front).toBe(shown.front);
    expect(setFull(full).full).toBeUndefined();
    expect(setFull(full, false)).toEqual(shown);
    expect(setFull(shown, true)).toEqual(full);
  });

  test("a hidden panel has none to fill", () => {
    expect(setFull(EMPTY_TABS)).toEqual(EMPTY_TABS);
    expect(setFull(setShown(shown, false), true).full).toBeUndefined();
  });

  test("hiding the panel ends it, and showing the panel again brings the split", () => {
    const hidden = setShown(setFull(shown), false);
    expect(hidden.shown).toBe(false);
    expect(hidden.full).toBeUndefined();
    expect(setShown(hidden, true).full).toBeUndefined();
  });

  test("closing the options page of an empty panel hides it and ends it", () => {
    const options = setFull(showOptions(EMPTY_TABS));
    expect(options.full).toBe(true);
    expect(closeOptions(options).full).toBeUndefined();
    expect(closeOptions(options).shown).toBe(false);
  });

  test("it is kept with the tab's other panel state, and a kept one only counts while the panel shows", () => {
    const full = setFull(openTab(openTab(EMPTY_TABS, "files"), "terminal"));
    expect(sanitize(JSON.parse(JSON.stringify(full)))).toEqual(full);
    expect(sanitize({ ...JSON.parse(JSON.stringify(full)), shown: false }).full).toBeUndefined();
    expect(sanitize({ ...JSON.parse(JSON.stringify(full)), full: "yes" }).full).toBeUndefined();
  });
});

test("two files get independent views of the same editor and keep their routing on a switch", () => {
  for (const kind of ["office#sheets", "office#documents", "office#slides", "creative#design", "creative#vector", "creative#pdf", "media#motion", "media#video", "whiteboard#whiteboard", "whiteboard#datapage"]) {
    const first = openTab(EMPTY_TABS, kind, { fresh: true, documentId: "a" });
    const both = openTab(first, kind, { fresh: true, documentId: "b" });
    expect(both.tabs).toHaveLength(2);
    expect(frontTab(both)?.documentId).toBe("b");
    expect(frontTab(front(both, first.front!))?.documentId).toBe("a");
    expect(sanitize(both).tabs.map(t => t.documentId)).toEqual(["a", "b"]);
  }
});
