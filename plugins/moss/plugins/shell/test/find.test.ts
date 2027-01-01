// What the search window finds, and in what order (find.ts).
import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { filtersOf, find, groupsOf, tileStep, projectThings, sessionThings, when, type Thing } from "../client/find";

const v = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, title: id, ...more });
const words = { here: "Studio", off: new Set(["Beta"]), untitled: "Untitled session", offline: (n: string) => `${n} is offline`, archived: "Archived" };
const ids = (things: readonly Thing[], q: string) => find(things, q).map((f) => f.thing.id);
const t = (title: string, more: Partial<Thing> = {}): Thing => ({ id: title, kind: "session", title, ...more });

describe("finding", () => {
  test("a title that starts with the word, then one with a word that does, then the word anywhere, then what stands beside a title", () => {
    const things = [t("Rooms", { detail: "lantern" }), t("The biglantern"), t("A lantern hall"), t("Lantern hall")];
    expect(ids(things, "lantern")).toEqual(["Lantern hall", "A lantern hall", "The biglantern", "Rooms"]);
  });

  test("every word has to be there, in any order; capitals and accents don't matter; of equals the latest is first", () => {
    const things = [t("Café menu", { at: 1 }), t("Menu for the cafe", { at: 5 }), t("Menu")];
    expect(ids(things, "MENU cafe")).toEqual(["Menu for the cafe", "Café menu"]);
    expect(ids(things, "menu hall")).toEqual([]);
  });

  test("a session is found by its project, folder, environment and branch; one that can't be reached says so; a side chat is no row", () => {
    const things = sessionThings([
      v("a", { root: "home/Studio/projects/garden", updatedAt: 1 }),
      v("b", { computer: "Beta", project: { id: "b", name: "Harbour" }, branch: "fix/tides", updatedAt: 3 }),
      v("c", { archived: true, title: " ", updatedAt: 2 }),
      v("d", { sideOf: "a" } as Partial<SessionView>),
      v("e", { kind: "bot" }),
    ], words);
    expect(things.map((x) => [x.id, x.title, x.detail])).toEqual([["b", "b", "Harbour · Beta is offline"], ["c", "Untitled session", "Archived"], ["a", "a", "garden"]]);
    for (const [q, id] of [["garden", "a"], ["harbour", "b"], ["beta", "b"], ["tides", "b"], ["archived", "c"]] as const) expect(ids(things, q)).toEqual([id]);
    expect(sessionThings([v("p", { title: "Harbour", project: { id: "p", name: "Harbour" } })], words)[0]!.detail).toBe("");
    expect(projectThings([v("b", { project: { id: "b", name: "Harbour" } }), v("m", { project: { id: "b", name: "Harbour" } })]).map((p) => p.title)).toEqual(["Harbour"]);
  });

  test("with nothing typed: the latest sessions and the first actions, none that was put away; on a kind's own tab, all of it", () => {
    const things = [...sessionThings(Array.from({ length: 20 }, (_, i) => v(`s${i}`, { updatedAt: i, ...(i === 19 ? { archived: true } : {}) })), words), t("New session", { kind: "action" }), t("Models", { kind: "setting" })];
    const first = groupsOf(things, "", undefined);
    expect(first.map((g) => [g.kind, g.rows.length])).toEqual([["recent", 8], ["action", 1]]);
    expect(first[0]!.rows[0]!.thing.id).toBe("s18");
    expect(groupsOf(things, "", "session")[0]!.rows).toHaveLength(20);
    expect(groupsOf(things, "", "setting")[0]!.rows).toHaveLength(1);
  });

  test("the kind with the best find stands first; words said in a session add it under the ones found by name, once", () => {
    const things = [...sessionThings([v("named", { title: "Terminal colours" }), v("spoken", { title: "Hall" })], words), t("Open the terminal", { kind: "action" }), t("Terminal", { kind: "setting", id: "exact" })];
    const said = [{ session: "named", at: 1, by: "agent" as const, text: "the terminal" }, { session: "spoken", at: 1, by: "person" as const, text: "a terminal, please" }, { session: "deleted", at: 1, by: "agent" as const, text: "terminal" }];
    const groups = groupsOf(things, "terminal", undefined, said);
    expect(groups.map((g) => g.kind)).toEqual(["setting", "session", "action"]);
    expect(groups[1]!.rows.map((r) => [r.thing.id, r.said?.text])).toEqual([["named", undefined], ["spoken", "a terminal, please"]]);
  });

  test("another version of a chat has a row for words that stand in it alone, under the chat's name", () => {
    const [front, behind] = sessionThings([v("a", { title: "Words", updatedAt: 2 }), v("b", { title: "Words", updatedAt: 1 })], words);
    const things = [front!, { ...behind!, behind: true as const }];
    const said = [{ session: "a", at: 1, by: "agent" as const, text: "a quince" }, { session: "b", at: 1, by: "agent" as const, text: "a quince there" }];
    expect(groupsOf(things, "words", "session")[0]!.rows.map((r) => r.thing.id)).toEqual(["a"]);
    expect(groupsOf(things, "quince", "session", said)[0]!.rows.map((r) => [r.thing.id, r.said?.text])).toEqual([["a", "a quince"], ["b", "a quince there"]]);
    expect(groupsOf(things, "", undefined)[0]!.rows).toHaveLength(1);
  });

  test("a phrase in quotes is one word; the kana's marks tell words apart; wide letters and a Mac's own spelling of a name are found", () => {
    const things = [t("Harbour map"), t("Map of the harbour"), t("バスの時刻表"), t("パスの設定"), t("２０２６年"), t("がくふ.pdf".normalize("NFD"))];
    expect(ids(things, '"harbour map"')).toEqual(["Harbour map"]);
    expect(ids(things, "harbour map")).toHaveLength(2);
    expect(ids(things, "バス")).toEqual(["バスの時刻表"]);
    expect(ids(things, "2026")).toEqual(["２０２６年"]);
    expect(ids(things, "がくふ")).toHaveLength(1);
  });

  test("2,000 matches announce the bound until the last session is found by name", () => {
    const many = Array.from({ length: 2_000 }, (_, i) => t(`Draft ${i}`));
    for (const kind of [undefined, "session"] as const) {
      expect(groupsOf(many, "draft", kind)[0]?.limited).toBe(true);
      const last = groupsOf(many, "draft 1999", kind)[0]!;
      expect(last.limited).toBeUndefined();
      expect(last.rows.map(r => r.thing.title)).toEqual(["Draft 1999"]);
    }
  });

  test("1,000 sessions are narrowed within a frame", () => {
    const things = sessionThings(Array.from({ length: 1_000 }, (_, i) => v(`s${i}`, { title: `Session ${i} about the ${["lantern", "harbour", "garden", "market"][i % 4]} hall`, root: `home/Studio/projects/p${i % 40}`, updatedAt: i })), words);
    groupsOf(things, "warm", undefined);
    const took: number[] = [];
    for (const q of ["l", "la", "lan", "lant", "lantern", "lantern h", "lantern hall", "lantern hall 9", "p12"]) {
      const began = performance.now();
      const rows = groupsOf(things, q, "session")[0]!.rows;
      took.push(performance.now() - began);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(60);
    }
    took.sort((a, b) => a - b);
    console.log(`search: 1,000 sessions in ${took[4]!.toFixed(1)} ms (middle), ${took.at(-1)!.toFixed(1)} ms (longest)`);
    expect(took[4]!).toBeLessThan(16);
  });

  test("the latest files stand among the latest sessions", () => {
    const things = [...sessionThings([v("a", { updatedAt: 3 }), v("b", { updatedAt: 1 })], words), t("tide.png", { kind: "file", at: 2 })];
    expect(groupsOf(things, "", undefined)[0]!.rows.map((r) => r.thing.title)).toEqual(["a", "tide.png", "b"]);
  });

  test("what there is to narrow by: only what something has", () => {
    const things = sessionThings([v("a", { project: { id: "a", name: "Harbour" } }), v("b", { computer: "Beta", archived: true })], words);
    expect(filtersOf(things, { waits: "Needs you", works: "Working", away: "Archived" }).map((f) => [f.group, f.label])).toEqual([["state", "Archived"], ["environment", "Beta"], ["environment", "Studio"], ["project", "Harbour"]]);
  });

  test("up and down reach every tile of a grid, column after column", () => {
    for (const count of [1, 3, 4, 6, 9]) for (const by of [1, -1] as const) {
      const seen = new Set<number>();
      for (let at = 0, n = 0; n < count; n++) { seen.add(at); at = tileStep(at, count, by, 4); }
      expect([count, by, seen.size]).toEqual([count, by, count]);
    }
    expect(tileStep(1, 6, 1, 4)).toBe(5);
    expect(tileStep(4, 6, -1, 4)).toBe(0);
  });

  test("when, in a word or two", () => {
    const now = new Date(2026, 11, 23, 15, 0).getTime();
    const at = (d: Date) => when(d.getTime(), now);
    expect([at(new Date(2026, 11, 23, 15, 0)), at(new Date(2026, 11, 23, 14, 48)), at(new Date(2026, 11, 23, 9, 0)), at(new Date(2026, 11, 22, 23, 0)), at(new Date(2026, 11, 20, 9, 0)), at(new Date(2026, 11, 1, 9, 0)), at(new Date(2025, 5, 3, 9, 0))])
      .toEqual(["Now", "12 min", "6 h", "Yesterday", "3 days ago", "Dec 1", "Jun 3, 2025"]);
  });
});
