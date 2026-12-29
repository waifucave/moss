// What was lost with a part whose page stopped, in the bell's list: beside the engine's notices, seen and put away here, in the app's language.
import { describe, expect, test } from "bun:test";
import { LostWork } from "../src/main/lost-work";
import { pageCall, type PageDeps } from "../src/main/core-pages";
import { noticeRows } from "../src/core/notices";
import { CORE_STRINGS_EN } from "../src/main/ui/core-strings";
import ja from "../src/main/ui/locales/ja.json";

const setup = () => {
  let now = 1_000;
  const asked: unknown[] = [], read: boolean[][] = [];
  const lost = new LostWork(() => (now += 1_000));
  const deps = {
    client: () => ({ request: async (method: string, params: unknown) => { asked.push([method, params]); return method === "notices.list" ? { notices: [{ id: "n1", text: "From the engine", at: 500, seen: true }] } : { ok: true }; } }),
    ownNotices: { rows: () => lost.rows((which) => `${which} stopped.`), take: (what: "seen" | "dismiss", id?: string) => lost.take(what, id) },
    noticesRead: (any: boolean, unseen: boolean) => read.push([any, unseen]),
  } as unknown as PageDeps;
  const list = async () => noticeRows(await pageCall("notices.list", {}, deps)).map((r) => `${r.text}${r.count > 1 ? ` x${r.count}` : ""}${r.seen ? "" : " new"}`);
  return { lost, deps, asked, read, list };
};

describe("lost work in the bell's list", () => {
  test("it stands beside the engine's, newest first, and the bell has its dot until somebody looked", async () => {
    const s = setup();
    expect(await s.list()).toEqual(["From the engine"]);
    s.lost.add(["Vector", "Document"]);
    s.lost.add(["Vector"]);
    expect(await s.list()).toEqual(["Vector stopped. x2 new", "Document stopped. new", "From the engine"]);
    await pageCall("notices.seen", {}, s.deps);
    expect(await s.list()).toEqual(["Vector stopped. x2", "Document stopped.", "From the engine"]);
    expect(s.read).toEqual([[true, false], [true, true], [true, false]]);
    // Lost again after that: a notice of its own.
    s.lost.add(["Vector"]);
    expect((await s.list())[0]).toBe("Vector stopped. new");
  });

  test("one is put away here, without the engine; all of them with the engine's", async () => {
    const s = setup();
    s.lost.add(["Vector", "Document"]);
    const [first] = noticeRows(await pageCall("notices.list", {}, s.deps));
    s.asked.length = 0;
    await pageCall("notices.dismiss", { id: first!.id }, s.deps);
    expect(s.asked).toEqual([]);
    expect(await s.list()).toHaveLength(2);
    await pageCall("notices.dismiss", { id: "n1" }, s.deps);
    await pageCall("notices.dismiss", {}, s.deps);
    expect(s.asked.filter((a) => (a as string[])[0] === "notices.dismiss")).toEqual([["notices.dismiss", { id: "n1" }], ["notices.dismiss", {}]]);
    expect(await s.list()).toEqual(["From the engine"]);
  });

  test("it has its words in both languages, with the part's name", () => {
    for (const words of [CORE_STRINGS_EN, ja.strings] as Record<string, unknown>[]) expect(words["moss.core.notices.work-lost"]).toContain("{which}");
  });
});
