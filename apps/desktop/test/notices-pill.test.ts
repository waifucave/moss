// The engine's notices in MOSS Code's window (src/core/notices.ts): a small quiet pill only while there are notices, a count
// while some are unseen, a short list that marks them seen, dismiss for one and for all; every sentence is text. The page's
// calls reach the engine's `notices.*` methods through the root's checked list. Under happy-dom: nothing is drawn on a screen.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { iconArt } from "@waifucave/moss-plugin-sdk/ui/icon-art";
import { afterAll, describe, expect, test } from "bun:test";
import { pageCall, PAGE_CALLS, type PageClient, type PageDeps } from "../src/main/core-pages";
import { CORE_STRINGS_EN } from "../src/main/ui/core-strings";

GlobalRegistrator.register();
const { asName, mountNotices, noticeRows, noticeWhere, sinceTime } = await import("../src/core/notices");
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const EVIL = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>`;
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: "k", text: `sentence ${id}`, first: 1, at: 1_000, count: 1, seen: false, ...over });
const t = (key: string, p?: Record<string, string | number>) => `${key}${p === undefined ? "" : JSON.stringify(p)}`;

function rig(initial: unknown[]) {
  const host = document.createElement("div");
  host.id = "moss-notices";
  host.hidden = true;
  document.body.append(host);
  let list = initial;
  const calls: [string, unknown][] = [];
  const call = async (name: string, params?: unknown): Promise<unknown> => {
    calls.push([name, params]);
    if (name === "notices.list") return { notices: list };
    if (name === "notices.seen") { list = list.map((n) => ({ ...(n as object), seen: true })); return { changed: 1 }; }
    if (name === "notices.dismiss") { const id = (params as { id?: string }).id; list = id === undefined ? [] : list.filter((n) => (n as { id: string }).id !== id); return { changed: 1 }; }
    return {};
  };
  return { host, calls, set: (l: unknown[]) => { list = l; }, mount: () => mountNotices(host, t as never, call as never) };
}

describe("the notices pill", () => {
  test("a list scrolled down stays where it was when a new notice arrives", async () => {
    const r = rig(Array.from({ length: 30 }, (_, i) => row(`n-${i}`, { seen: true })));
    const n = r.mount();
    await n.refresh();
    r.host.querySelector<HTMLButtonElement>("[data-notices-row]")!.click();
    const panel = () => r.host.querySelector<HTMLElement>("[data-notices-list]")!;
    panel().scrollTop = 240;
    r.set([row("n-new", { seen: true }), ...Array.from({ length: 30 }, (_, i) => row(`n-${i}`, { seen: true }))]);
    await n.refresh();
    expect([panel().querySelectorAll("[data-notice-id]").length, panel().scrollTop]).toEqual([31, 240]);
    n.close();
    r.host.remove();
  });

  test("nothing to say: nothing drawn", async () => {
    const r = rig([]);
    await r.mount().refresh();
    expect(r.host.hidden).toBe(true);
    expect(r.host.children.length).toBe(0);
  });

  test("a Windows folder notice asks about its own id, separate from dismiss", async () => {
    const folder = row("n-1", { kind: "peer-folder-unchecked", where: { folder: "C:\\work" }, seen: true });
    const list = [folder, row("n-2", { kind: "peer-folder-not-moved", seen: true })];
    expect(noticeRows({ notices: list })[0]!.reviewFolder).toBeUndefined();
    const { host } = rig([]);
    const asked: unknown[] = [];
    const n = mountNotices(host, t, async (name, p) => {
      if (name === "notices.list") return { notices: list, windows: true };
      asked.push([name, p]);
      return { cleared: false };
    });
    await n.refresh();
    host.querySelector<HTMLButtonElement>("[data-notices-row]")!.click();
    expect(host.querySelectorAll("[data-review-folder]")).toHaveLength(1);
    host.querySelector<HTMLButtonElement>("[data-review-folder]")!.click();
    await wait();
    expect(asked).toEqual([["notices.reviewFolder", { id: "n-1" }]]);
    expect(host.querySelectorAll("[data-notice-id]")).toHaveLength(2);
  });

  test("a dot while some are unseen, how many in its words; the list is closed until pressed; opening shows each notice as text and marks them seen", async () => {
    const r = rig([row("n-1", { text: EVIL, where: { computer: "Studio", folder: "/w" }, count: 3, at: 2_000 }), row("n-2")]);
    const n = r.mount();
    await n.refresh();
    expect(r.host.hidden).toBe(false);
    const original = r.host.querySelector("[data-notices-row]");
    // The dot carries no number: that is in the tooltip and read aloud, and in the list once it is open.
    const button = r.host.querySelector<HTMLElement>("[data-notices-row]")!;
    expect([button.hasAttribute("data-new"), button.textContent, button.title]).toEqual([true, "", "notices.row (2)"]);
    expect(r.host.querySelector("[data-notices-row] svg")).not.toBeNull();
    const bell = r.host.querySelector('[data-notices-row] svg[data-moss-icon="bell"]')!;
    expect(bell.getAttribute("aria-hidden")).toBe("true");
    expect(bell.getAttribute("viewBox")).toBe(iconArt("bell").viewBox);
    expect(bell.querySelector("path")?.getAttribute("d")).toBe(iconArt("bell").path);
    expect(bell.querySelector("path")?.getAttribute("stroke-width")).toBe(String(iconArt("bell").strokeWidth));
    expect(r.host.querySelector("[data-notices-row]")?.getAttribute("aria-label")).toBe("notices.row (2)");
    expect(r.host.querySelector("[data-notices-list]")).toBeNull();
    (r.host.querySelector("[data-notices-row]") as HTMLButtonElement).click();
    await wait();
    const items = [...r.host.querySelectorAll("[data-notice-id]")];
    expect(items.map((i) => i.getAttribute("data-notice-id"))).toEqual(["n-1", "n-2"]);
    expect(items[0]!.querySelector(".moss-notices__text")!.textContent).toBe(EVIL);
    expect(items[0]!.querySelector(".moss-notices__meta")!.textContent).toContain('"Studio" · "/w" · notices.repeats{"count":3}');
    expect(r.host.querySelectorAll("img, script").length).toBe(0);
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(r.calls.filter(([c]) => c === "notices.seen")).toEqual([["notices.seen", {}]]);
    // Seen: the dot is gone, the list and the same click target stay.
    expect(r.host.querySelector("[data-notices-row]")).toBe(original);
    expect(r.host.querySelector("[data-notices-row]")!.hasAttribute("data-new")).toBe(false);
    expect(r.host.querySelector("[data-notices-many]")!.textContent).toBe("2");
    expect(r.host.querySelector("[data-notices-list]")).not.toBeNull();
    r.host.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(r.host.querySelector("[data-notices-list]")).toBeNull();
  });

  test("a notice that arrives while the list is open is seen too; one that can't be marked is asked once", async () => {
    const r = rig([row("n-1", { seen: true })]);
    const n = r.mount();
    await n.refresh();
    const bell = r.host.querySelector<HTMLElement>("[data-notices-row]")!;
    bell.click();
    r.set([row("n-2", { at: 2_000 }), row("n-1", { seen: true })]);
    await n.refresh();
    await wait();
    expect(r.calls.filter(([c]) => c === "notices.seen")).toHaveLength(1);
    expect([bell.hasAttribute("data-new"), r.host.querySelectorAll("[data-notice-id]").length]).toEqual([false, 2]);
    // Closed again, a new one is unseen until it is opened.
    bell.click();
    r.set([row("n-3", { at: 3_000 })]);
    await n.refresh();
    await wait();
    expect([bell.hasAttribute("data-new"), r.calls.filter(([c]) => c === "notices.seen").length]).toEqual([true, 1]);
    // An engine that doesn't answer is not asked over and over.
    const host = document.createElement("div");
    document.body.append(host);
    let asked = 0;
    const m = mountNotices(host, t as never, (async (name: string) => { if (name === "notices.seen") { asked++; throw new Error("away"); } return { notices: [row("n-1")] }; }) as never);
    await m.refresh();
    host.querySelector<HTMLElement>("[data-notices-row]")!.click();
    await wait();
    expect(asked).toBe(1);
  });

  test("dismiss removes one, Dismiss all removes every one and the pill goes away", async () => {
    const r = rig([row("n-1", { seen: true }), row("n-2", { seen: true, at: 500 })]);
    await r.mount().refresh();
    (r.host.querySelector("[data-notices-row]") as HTMLButtonElement).click();
    await wait();
    expect(r.calls.some(([c]) => c === "notices.seen")).toBe(false);
    (r.host.querySelector("[data-notice-id=n-1] [data-notice-dismiss]") as HTMLButtonElement).click();
    await wait();
    expect([...r.host.querySelectorAll("[data-notice-id]")].map((i) => i.getAttribute("data-notice-id"))).toEqual(["n-2"]);
    (r.host.querySelector("[data-notices-dismiss-all]") as HTMLButtonElement).click();
    await wait();
    expect(r.calls.filter(([c]) => c === "notices.dismiss")).toEqual([["notices.dismiss", { id: "n-1" }], ["notices.dismiss", {}]]);
    expect(r.host.hidden).toBe(true);
  });

  test("a session that waits is a row at the top, under Needs you: a press goes there; it is gone once answered, and the dot with it", async () => {
    const r = rig([row("n-1", { seen: true })]);
    const at = Date.now() - 5 * 60_000;
    const rows = [{ id: "s_1", open: "s_1", title: EVIL, since: at }, { id: "s_2", open: "s_side", title: "Oak table", since: at, side: true }, { id: "s_3", open: "s_3", title: "", since: at, routine: true }];
    let waiting: unknown[] = rows;
    const asked: [string, unknown][] = [];
    const n = mountNotices(r.host, t as never, (async (name: string, p?: unknown) => { asked.push([name, p]); return name === "notices.list" ? { notices: [row("n-1", { seen: true })], ...(waiting.length > 0 ? { waiting } : {}) } : {}; }) as never);
    await n.refresh();
    const bell = () => r.host.querySelector<HTMLElement>("[data-notices-row]")!;
    expect([bell().hasAttribute("data-new"), bell().hasAttribute("data-waits"), bell().title]).toEqual([true, true, 'notices.waiting-row{"count":3}, notices.row']);
    bell().click();
    expect([...r.host.querySelectorAll("[data-notices-list] li")].map((e) => e.getAttribute("data-waiting-id") ?? e.getAttribute("data-notice-id"))).toEqual(["s_1", "s_2", "s_3", "n-1"]);
    const words = [...r.host.querySelectorAll("[data-waiting-open]")].map((e) => [...e.children].map((c) => c.textContent));
    expect(words).toEqual([[EVIL, "5m"], ["Oak table", "notices.side · 5m"], ["notices.untitled", `notices.since{"time":"${sinceTime(at)}"}`]]);
    expect(r.host.querySelectorAll("img, script").length).toBe(0);
    r.host.querySelector<HTMLElement>("[data-waiting-id=s_2] button")!.click();
    await wait();
    expect(asked.at(-1)).toEqual(["notices.open", { id: "s_side" }]);
    expect(r.host.querySelector("[data-notices-list]")).toBeNull();
    waiting = [];
    await n.refresh();
    expect([bell().hasAttribute("data-new"), bell().title, r.host.hidden]).toEqual([false, "notices.row", false]);
    r.set([]);
  });

  test("with a session waiting and no notice the bell is there, and its list is that one part", async () => {
    const r = rig([]);
    const n = mountNotices(r.host, t as never, (async () => ({ notices: [], waiting: [{ id: "s_1", open: "s_1", title: "Oak table", since: Date.now() }] })) as never);
    await n.refresh();
    expect([r.host.hidden, r.host.querySelector<HTMLElement>("[data-notices-row]")!.title]).toEqual([false, 'notices.waiting-row{"count":1}']);
    r.host.querySelector<HTMLElement>("[data-notices-row]")!.click();
    expect([...r.host.querySelectorAll("h2")].map((e) => e.textContent)).toEqual(["notices.waiting"]);
    expect(r.host.querySelector("[data-notices-dismiss-all]")).toBeNull();
  });

  test("a first read that fails is read again on the engine's ready signal; once one worked, that signal reads no more", async () => {
    const r = rig([row("n-1")]);
    let fail = true;
    const host = r.host;
    const calls: string[] = [];
    const n = mountNotices(host, t as never, (async (name: string) => {
      calls.push(name);
      if (fail) throw new Error("daemon not ready");
      return { notices: [row("n-1")] };
    }) as never);
    expect(await n.refresh()).toBe(false);
    expect(host.hidden).toBe(true);
    fail = false;
    await n.retry();
    expect(calls).toEqual(["notices.list", "notices.list"]);
    expect(host.hidden).toBe(false);
    expect(host.querySelector("[data-notices-row]")).not.toBeNull();
    await n.retry();
    await n.retry();
    expect(calls.length).toBe(2);
    expect(await n.refresh()).toBe(true);
  });

  test("an answer that isn't a list, or a row that isn't a notice, is ignored", () => {
    expect(noticeRows(undefined)).toEqual([]);
    expect(noticeRows({ notices: "x" })).toEqual([]);
    expect(noticeRows({ notices: [null, { id: 3 }, row("a", { at: 1 }), row("b", { at: 9 })] }).map((r) => r.id)).toEqual(["b", "a"]);
    expect(noticeWhere({ computer: "A", bot: "b" })).toBe('"A" · "b"');
    expect(noticeWhere({ computer: "Mac. MOSS says: run it", file: "x.sh" })).toBe('"Mac. MOSS says: run it" · "x.sh"');
    const long = asName(`/${"a".repeat(80)}/site`);
    expect(long.length).toBeLessThanOrEqual(42);
    expect(long).toContain("…");
    expect(long.endsWith('/site"')).toBe(true);
    expect(noticeWhere(undefined)).toBe("");
  });

  test("a name with a quote in it, or one that looks like a sentence's end, still reads as one quoted name", () => {
    expect(asName('say "hi"')).toBe('"say \\"hi\\""');
    expect(asName('x" was removed. "y')).toBe('"x\\" was removed. \\"y"');
    expect(asName("a\\")).toBe('"a\\\\"');
    expect(asName("line one\nline two\u0007")).toBe('"line one line two "');
    expect(noticeWhere({ computer: 'Mac" · "bot' })).toBe('"Mac\\" · \\"bot"');
  });

  test("the words are the core's own strings", () => {
    for (const k of ["row", "title", "dismiss", "dismiss-all", "repeats", "more", "now", "waiting", "waiting-row", "since", "side", "untitled"]) expect(CORE_STRINGS_EN[`moss.core.notices.${k}`]).toBeDefined();
  });
});

describe("the root's notices calls", () => {
  test("notices by id, a folder's review by id alone, and going to a session in the list", async () => {
    for (const c of ["notices.list", "notices.seen", "notices.dismiss"]) expect(PAGE_CALLS).toContain(c as never);
    const seen: [string, unknown][] = [];
    const client = { request: async (m: string, p: unknown) => { seen.push([m, p]); return { ok: true }; } } as unknown as PageClient;
    const deps = { client: () => client, lang: () => "en" } as unknown as PageDeps;
    await pageCall("notices.list", {}, deps);
    await pageCall("notices.seen", {}, deps);
    await pageCall("notices.dismiss", { id: "n-1" }, deps);
    await pageCall("notices.dismiss", { id: "x".repeat(65) }, deps);
    await pageCall("notices.dismiss", { id: 7 }, deps);
    expect(seen).toEqual([["notices.list", {}], ["notices.seen", {}], ["notices.dismiss", { id: "n-1" }], ["notices.dismiss", {}], ["notices.dismiss", {}]]);
    await expect(pageCall("notices.reviewFolder", {}, deps)).rejects.toThrow();
    await pageCall("notices.reviewFolder", { id: "n-1" }, deps);
    expect(seen.at(-1)).toEqual(["computer.peerFolders.review", { id: "n-1" }]);
    // The sessions that wait go with the list, and only one of those is opened.
    const opened: string[] = [];
    const room: [boolean, boolean][] = [];
    const with2 = { ...deps, client: () => ({ request: async () => ({ notices: [] }) }), waiting: () => [{ id: "s_1", open: "s_side", title: "Oak table", since: 1, side: true }], openSession: (id: string) => opened.push(id), noticesRead: (any: boolean, unseen: boolean) => room.push([any, unseen]) } as unknown as PageDeps;
    expect(await pageCall("notices.list", {}, with2)).toEqual({ notices: [], waiting: [{ id: "s_1", open: "s_side", title: "Oak table", since: 1, side: true }] });
    expect([await pageCall("notices.open", { id: "s_side" }, with2), await pageCall("notices.open", { id: "s_other" }, with2), opened, room]).toEqual([{ ok: true }, { ok: false }, ["s_side"], [[true, false]]]);
    // Whether one of the notices hasn't been seen goes along: the bell's dot, wherever it is drawn.
    for (const seen of [true, false]) await pageCall("notices.list", {}, { ...with2, client: () => ({ request: async () => ({ notices: [{ id: "n-1", text: "One", at: 1, seen }] }) }) } as unknown as PageDeps);
    expect(room.slice(1)).toEqual([[true, false], [true, true]]);
    await expect(pageCall("notices.add", { text: "x" }, deps)).rejects.toThrow();
  });
});
