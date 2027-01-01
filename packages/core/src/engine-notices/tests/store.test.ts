import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineNotice } from "@waifucave/moss-protocol";
import { EngineNoticeStore, noticesPath } from "../store";
import { planNearlyUsedWords } from "../../bots/own-work";
import { shellFoldersNotice } from "../../approvals/shell-grant-watch";
import { linkAdvice } from "../../fence/win-home-registry";

const homes: string[] = [];
function home(): string {
  const h = mkdtempSync(join(tmpdir(), "moss-notices-"));
  homes.push(h);
  return h;
}
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });

function make(h: string, extra: { max?: number } = {}) {
  let t = 1_000;
  const changes: { notices: EngineNotice[]; gone: boolean }[] = [];
  const logs: string[] = [];
  const store = new EngineNoticeStore({ home: h, now: () => (t += 10), minIntervalMs: 0, emit: (c) => changes.push(c), log: (l) => logs.push(l), ...extra });
  return { store, changes, logs };
}

const unchecked = (computer = "Studio", folder = "/work/app") => ({ kind: "peer-folder-unchecked", text: "A command from another environment left files MOSS couldn't check.", where: { computer, folder } });

describe("the engine's notices", () => {
  test("add keeps a plain notice, unseen, and tells the apps", () => {
    const { store, changes } = make(home());
    const n = store.add(unchecked())!;
    expect(n).toMatchObject({ kind: "peer-folder-unchecked", count: 1, seen: false, where: { computer: "Studio", folder: "/work/app" } });
    expect(store.list()).toEqual({ notices: [n], unseen: 1 });
    expect(changes).toEqual([{ notices: [n], gone: false }]);
  });

  test("the same kind and where, said again, is one notice: the count goes up, it is unseen again and newest", () => {
    const { store } = make(home());
    const a = store.add(unchecked())!;
    store.add({ kind: "two-relays", text: "Two relays are on." });
    store.seen();
    const again = store.add({ ...unchecked(), text: "A newer sentence." })!;
    expect(again.id).toBe(a.id);
    expect(again).toMatchObject({ count: 2, seen: false, text: "A newer sentence.", first: a.first });
    expect(again.at).toBeGreaterThan(a.at);
    const { notices, unseen } = store.list();
    expect(notices.map((n) => n.kind)).toEqual(["peer-folder-unchecked", "two-relays"]);
    expect(unseen).toBe(1);
    // A different folder is a different notice.
    store.add(unchecked("Studio", "/work/other"));
    expect(store.list().notices).toHaveLength(3);
  });

  test("bounded: only the newest are kept, the dropped ones are told as gone", () => {
    const { store, changes } = make(home(), { max: 3 });
    for (let i = 0; i < 5; i++) store.add({ kind: "k", text: `n${i}`, where: { folder: `/f${i}` } });
    expect(store.list().notices.map((n) => n.text)).toEqual(["n4", "n3", "n2"]);
    const gone = changes.filter((c) => c.gone).flatMap((c) => c.notices.map((n) => n.text));
    expect(gone).toEqual(["n0", "n1"]);
  });

  test("the list survives a restart on the same home, and a repeat after it still coalesces", () => {
    const h = home();
    const first = make(h).store;
    const a = first.add(unchecked())!;
    first.add({ kind: "two-relays", text: "Two relays are on." });
    first.seen(a.id);
    const second = make(h).store;
    const { notices, unseen } = second.list();
    expect(notices.map((n) => n.kind)).toEqual(["two-relays", "peer-folder-unchecked"]);
    expect(unseen).toBe(1);
    expect(notices[1]).toMatchObject({ id: a.id, seen: true });
    expect(second.add(unchecked())!.id).toBe(a.id);
    expect(second.list().notices).toHaveLength(2);
    expect(JSON.parse(readFileSync(noticesPath(h), "utf8")).notices).toHaveLength(2);
  });

  test("seen marks one or all and keeps them; dismiss removes one or all; the same thing later is new", () => {
    const { store, changes } = make(home());
    const a = store.add(unchecked("A"))!;
    const b = store.add(unchecked("B"))!;
    expect(store.seen(a.id)).toBe(1);
    expect(store.seen(a.id)).toBe(0);
    expect(store.list()).toMatchObject({ unseen: 1 });
    expect(store.list().notices).toHaveLength(2);
    expect(store.seen()).toBe(1);
    expect(store.list().unseen).toBe(0);
    expect(store.dismiss("nope")).toBe(0);
    expect(store.dismiss(a.id)).toBe(1);
    expect(store.list().notices.map((n) => n.id)).toEqual([b.id]);
    expect(changes.at(-1)).toMatchObject({ gone: true, notices: [{ id: a.id }] });
    expect(store.dismiss()).toBe(1);
    expect(store.list()).toEqual({ notices: [], unseen: 0 });
    const fresh = store.add(unchecked("A"))!;
    expect(fresh.id).not.toBe(a.id);
    expect(fresh.count).toBe(1);
  });

  test("a sentence and a where are cleaned and cut; an unusable kind or an empty sentence is refused", () => {
    const { store } = make(home());
    const n = store.add({ kind: "k", text: `  hidden‮​  words\n\n${"x".repeat(900)}`, where: { computer: "Pi\u0007xel", folder: "/a/b".repeat(300), bot: "  " } })!;
    expect(n.text.startsWith("hidden words xxx")).toBe(true);
    expect([...n.text].length).toBeLessThanOrEqual(400);
    expect(n.where).toEqual({ computer: "Pi xel", folder: expect.any(String) });
    expect([...n.where!.folder!].length).toBeLessThanOrEqual(300);
    expect(store.add({ kind: "Bad Kind", text: "x" })).toBeUndefined();
    expect(store.add({ kind: "k", text: " ​ " })).toBeUndefined();
  });

  test("a notice carries the keys of its words and the names in them, also of a sentence that is cut, and after a restart", () => {
    const h = home(), { store } = make(h), folder = `/w/${"x".repeat(300)}`, long = shellFoldersNotice("Fern", [folder]);
    store.add({ kind: "shell-folders-given", text: long, where: { bot: "fern" } });
    store.add({ kind: "home-item-link", text: linkAdvice("/a/one"), where: { file: "/a/one" } });
    store.add({ kind: "warning.plan", warning: "plan", ...planNearlyUsedWords({ usedPercent: 95, plan: "Claude" }) , text: planNearlyUsedWords({ usedPercent: 95, plan: "Claude" }).title });
    store.add({ kind: "k", text: "Words of no list." });
    const keys = () => store.list().notices.map((n) => n.told);
    const kept: EngineNotice["told"][] = [undefined, { text: { key: "notice.planTitle", names: { percent: "95", plan: "Claude" } }, said: { key: "notice.planSaid" } }, { text: { key: "said.isALinkMossCantProtectIt", names: { a: "/a/one" } } }, { text: { key: "said.wasGivenWriteAccessForIts", names: { a: "Fern", b: folder } } }];
    expect(long.length).toBeGreaterThan(400);
    expect(keys()).toEqual(kept);
    store.flush();
    expect(make(h).store.list().notices.map((n) => n.told)).toEqual(kept);
    // An older engine reads the notices by the shape it knows: the keys stand beside them. One it wrote has none: they are read from the sentence.
    const file = JSON.parse(readFileSync(noticesPath(h), "utf8")) as { notices: object[]; told?: object };
    expect(file.notices.some((n) => "told" in n)).toBe(false);
    delete file.told;
    writeFileSync(noticesPath(h), JSON.stringify(file));
    expect(make(h).store.list().notices.map((n) => n.told).slice(0, 3)).toEqual(kept.slice(0, 3));
  });

  test("a file that can't be read is an empty list, said in the log; a bad entry is dropped, the rest kept", () => {
    const h = home();
    writeFileSync(noticesPath(h), "{ not json");
    const a = make(h);
    expect(a.store.list().notices).toEqual([]);
    expect(a.logs.join("\n")).toContain("didn't parse");
    const good = { id: "n-1", kind: "k", text: "ok", first: 1, at: 2, count: 1, seen: false };
    writeFileSync(noticesPath(h), JSON.stringify({ v: 1, notices: [good, { id: "x" }, { ...good, id: "n-2", text: "<".repeat(5000) }] }));
    expect(make(h).store.list().notices.map((n) => n.id)).toEqual(["n-1"]);
  });

  test("a save that fails never fails the source", () => {
    const h = home();
    writeFileSync(join(h, "afile"), "x");
    const { store, logs } = make(join(h, "afile")); // the home is a file: nothing can be made under it
    expect(store.add(unchecked())).toBeDefined();
    expect(logs.some((l) => l.includes("couldn't be saved"))).toBe(true);
  });

  test("one environment's notices of one kind keep the newest few apart and fold older ones into a count; other kinds and environments are untouched", () => {
    const { store, changes } = make(home());
    store.add({ kind: "two-relays", text: "Two relays are on." });
    store.add(unchecked("Other", "/o"));
    for (let i = 0; i < 25; i++) store.add(unchecked("Flood", `/f${i}`));
    const { notices } = store.list();
    const flood = notices.filter((n) => n.where?.computer === "Flood");
    expect(flood).toHaveLength(10);
    expect(flood.map((n) => n.where!.folder)).toEqual(Array.from({ length: 10 }, (_, i) => `/f${24 - i}`));
    // The 15 older ones are counted on the oldest kept.
    expect(flood.at(-1)!.more).toBe(15);
    expect(flood.slice(0, -1).every((n) => n.more === undefined)).toBe(true);
    expect(notices.some((n) => n.kind === "two-relays")).toBe(true);
    expect(notices.some((n) => n.where?.computer === "Other")).toBe(true);
    expect(changes.some((c) => c.gone)).toBe(true);
  });

  test("the cap never evicts a standing notice for per-event ones: twelve environments past the cap, two relays still listed", () => {
    const { store } = make(home(), { max: 20 });
    store.add({ kind: "two-relays", text: "Two relays are on." });
    for (let c = 0; c < 12; c++) for (let i = 0; i < 5; i++) store.add(unchecked(`Computer${c}`, `/f${i}`));
    const { notices } = store.list();
    expect(notices).toHaveLength(20);
    expect(notices.some((n) => n.kind === "two-relays")).toBe(true);
  });

  test("past the cap the oldest seen per-event notice goes before an unseen one", () => {
    const { store } = make(home(), { max: 3 });
    store.add(unchecked("A", "/1"));
    store.add(unchecked("B", "/2"));
    store.add(unchecked("C", "/3"));
    store.seen(store.list().notices.find((n) => n.where?.computer === "B")!.id);
    store.add(unchecked("D", "/4"));
    expect(store.list().notices.map((n) => n.where?.computer).sort()).toEqual(["A", "C", "D"]);
  });

  test("a burst writes the file and tells the apps once per interval, then once more at the end", async () => {
    const h = home();
    const changes: { notices: EngineNotice[]; gone: boolean }[] = [];
    const store = new EngineNoticeStore({ home: h, minIntervalMs: 50, emit: (c) => changes.push(c) });
    for (let i = 0; i < 30; i++) store.add({ kind: "k", text: `n${i}`, where: { computer: `c${i}` } });
    expect(changes.length).toBeLessThanOrEqual(1);
    await new Promise((r) => setTimeout(r, 120));
    expect(changes.filter((c) => !c.gone).flatMap((c) => c.notices).length).toBe(30);
    expect(changes.length).toBeLessThanOrEqual(2);
    expect(JSON.parse(readFileSync(noticesPath(h), "utf8")).notices).toHaveLength(30);
    // flush() writes a waiting change at once.
    store.add({ kind: "k", text: "late", where: { computer: "late" } });
    store.flush();
    expect(JSON.parse(readFileSync(noticesPath(h), "utf8")).notices).toHaveLength(31);
  });
});
