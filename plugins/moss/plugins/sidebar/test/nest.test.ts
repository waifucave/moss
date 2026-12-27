import { describe, expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { nested, parentsIn, placesFor, topOf, underLabels } from "../client/nest";
import type { SidebarSession } from "../client/types";

const s = (id: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, root: "home/Studio/moss", ...more });
const row = (id: string): SidebarSession => ({ id, title: id, status: "idle" });
const drawn = (rows: readonly SidebarSession[]) => rows.map((r) => `${"  ".repeat(r.depth ?? 0)}${r.heading ? "# " : ""}${r.title}`);

describe("which session stands under which", () => {
  test("a long folder keeps its order with one parent lookup per session", () => {
    const rows = Array.from({ length: 300 }, (_, i) => row(String(i)));
    let reads = 0;
    class Parents extends Map<string, string> {
      override get(id: string) { reads++; return super.get(id); }
    }
    const parents = new Parents([["299", "0"], ["1", "0"], ["2", "1"], ["3", "outside"]]);
    const result = nested(rows, parents);
    expect(drawn(result).slice(0, 5)).toEqual(["0", "  1", "    2", "  299", "3"]);
    expect(result).toHaveLength(rows.length);
    expect(reads).toBe(rows.length);
  });

  test("where the person put it comes before where it came from; put at the top, or under one that is gone, it stands there", () => {
    const list = [s("lead"), s("other"), s("moved", { parent: "lead", under: "other" }), s("top", { parent: "lead", under: null }), s("lost", { parent: "lead", under: "gone" }), s("child", { parent: "lead" })];
    expect([...parentsIn(list)]).toEqual([["moved", "other"], ["child", "lead"]]);
  });

  test("a round that two environments made between them is broken: every one of it is drawn, once", () => {
    const list = [s("a", { under: "b" }), s("b", { under: "a" }), s("c", { under: "a" })];
    const parents = parentsIn(list);
    expect(topOf("c", parents)).toBe("b");
    expect(drawn(nested(list.map((x) => row(x.id)), parents))).toEqual(["b", "  a", "    c"]);
    expect(placesFor("c", list).map((x) => x.id).sort()).toEqual(["a", "b"]);
  });

  test("it can stand under any other coding session but those below it, the last used first", () => {
    const list = [s("a", { updatedAt: 1 }), s("b", { under: "a", updatedAt: 9 }), s("c", { parent: "b", updatedAt: 8 }), s("d", { updatedAt: 3 }), s("e", { updatedAt: 5 }), s("chat", { chat: {} as never }), s("put", { archived: true })];
    expect(placesFor("a", list).map((x) => x.id)).toEqual(["e", "d"]);
    expect(placesFor("c", list).map((x) => x.id)).toEqual(["b", "e", "d", "a"]);
  });

  test("one another session's agent started stands under it, over several levels, wherever its own folder is", () => {
    const list = [s("deep", { parent: "child" }), s("lead"), s("child", { startedBy: { kind: "session", session: "lead" }, root: "home/Studio/worktree" }), s("alone")];
    const parents = parentsIn(list);
    expect([...parents]).toEqual([["deep", "child"], ["child", "lead"]]);
    expect(topOf("deep", parents)).toBe("lead");
    expect(drawn(nested(list.map((x) => row(x.id)), parents))).toEqual(["lead", "  child", "    deep", "alone"]);
  });

  test("one that a bot's session started stands under that one", () => {
    const list = [s("tests", { startedBy: { kind: "session", session: "bots" }, updatedAt: 9 }), s("bots", { kind: "agent", bot: "alpha", parent: "b_alpha", startedBy: { kind: "bot", bot: "alpha", session: "b_alpha" } })];
    expect(drawn(nested(list.map((x) => row(x.id)), parentsIn(list)))).toEqual(["bots", "  tests"]);
  });

  test("one that goes on from another stands under that one, beside those its agent started; its origin gone, it stands by itself", () => {
    const list = [s("lead"), s("child", { parent: "lead" }), s("branch", { branchOf: "child", parent: "lead" }), s("orphan", { branchOf: "gone", parent: "lead" })];
    expect(drawn(nested(list.map((x) => row(x.id)), parentsIn(list)))).toEqual(["lead", "  child", "    branch", "orphan"]);
  });

  test("a pinned one stands by itself, one whose starter isn't in the list too, and a project keeps to its own", () => {
    const project = { id: "store", name: "Store" };
    expect([...parentsIn([s("lead"), s("pinned", { parent: "lead", pinned: true }), s("lost", { parent: "gone" }), s("member", { parent: "lead", project })])]).toEqual([]);
  });

  test("records that name each other never lose a session", () => {
    const list = [s("a", { parent: "b" }), s("b", { parent: "a" }), s("c", { parent: "c" })];
    expect(nested(list.map((x) => row(x.id)), parentsIn(list)).map((r) => r.id).sort()).toEqual(["a", "b", "c"]);
  });

  test("a label is a heading in its folder's list, over the sessions that have it and what stands under those", () => {
    const list = [s("alone"), s("lead"), s("child", { parent: "lead" }), s("other")];
    const rows = nested(list.map((x) => row(x.id)), parentsIn(list));
    const labels: Record<string, string> = { lead: "Work in progress", other: "work in Progress" };
    expect(drawn(underLabels(rows, "home/Studio/moss", (id) => labels[id]))).toEqual(["# Work in progress", "  lead", "    child", "  other", "alone"]);
  });
});
