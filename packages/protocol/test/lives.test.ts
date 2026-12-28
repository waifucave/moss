// Every call a person can make says where its thing lives (src/lives.ts), so none is left out of the one door by forgetting it.
import { describe, expect, test } from "bun:test";
import { carried, LIVES, LIVES_NAMES, MOSS_METHODS, BY_ITS_PLACE, ON_EVERY_ONE, OTHER_WAYS } from "../src/index";

const PERSON = ["app", "cli", "remote", "layer"];
const persons = [...MOSS_METHODS.values()].filter((m) => m.direction === "to-daemon" && m.roles.some((r) => PERSON.includes(r)));
/** The params a call takes, of every shape it has. */
const keysOf = (schema: unknown): string[] => {
  const s = schema as { shape?: object; options?: unknown[]; def?: { options?: unknown[]; innerType?: unknown; in?: unknown; schema?: unknown } };
  if (s.shape !== undefined) return Object.keys(s.shape);
  return [...(s.options ?? s.def?.options ?? []), ...[s.def?.innerType, s.def?.in, s.def?.schema].filter((x) => x !== undefined)].flatMap(keysOf);
};

describe("where a call's thing lives", () => {
  test("every call a person can make has one line, and no line is of a call that isn't there", () => {
    expect(persons.map((m) => m.name).filter((n) => !LIVES.has(n))).toEqual([]);
    expect([...LIVES.keys()].filter((n) => MOSS_METHODS.get(n) === undefined)).toEqual([]);
    expect(LIVES_NAMES.filter((n, i) => LIVES_NAMES.indexOf(n) !== i)).toEqual([]);
  });

  test("the param a line names is one the call takes", () => {
    expect([...LIVES].filter(([n, l]) => l.key !== undefined && !keysOf(MOSS_METHODS.get(n)!.params).includes(l.key)).map(([n, l]) => `${n}: ${l.key}`)).toEqual([]);
  });

  // The ways beside the door, by how many calls each still has: a number here goes down, and a way goes with its last one.
  test("no call takes a way beside the door that isn't counted here", () => {
    const n: Record<string, number> = {};
    const every: Record<string, number> = {};
    for (const l of LIVES.values()) { const way = l.by ?? l.older; if (way !== undefined) { const at = way in ON_EVERY_ONE || way in BY_ITS_PLACE ? every : n; at[way] = (at[way] ?? 0) + 1; } }
    // (What every environment has itself, and what is found by its place, is no way beside the door, and stays.)
    expect(LIVES.get("session.toolPreview")).toEqual({ of: "session", key: "id", by: "copy" });
    expect(LIVES.get("session.findFiles")).toEqual({ of: "session", key: "id", by: "tree", paired: "search a session folder" });
    expect(LIVES.get("library.create")).toEqual({ of: "here", paired: "create a file in the library" });
    expect(every).toEqual({ copy: 19, told: 63, tree: 21, files: 3, page: 10 });
    expect(Object.keys(n).sort()).toEqual(Object.keys(OTHER_WAYS).sort());
    expect(n).toMatchInlineSnapshot(`
      {
        "cards": 3,
        "end": 1,
        "gone": 1,
        "live": 7,
        "message": 1,
        "put": 4,
        "settings": 6,
        "start": 9,
        "work": 18,
      }
    `);
    expect([...LIVES.keys()].filter((m) => carried(m) !== undefined).length).toBe(126);
  });
});
