// Windows' credential store loses changes made side by side (`auth/in-turn.ts`): the calls go one at a time, a change is made until a read shows it.
import { describe, expect, test } from "bun:test";
import { CHANGE_TRIES, inTurn } from "../../src/auth/in-turn";
import type { SecretsCalls } from "../../src/auth/test-isolation";

const at = (name: string) => ({ service: "com.waifucave.moss.core.test.in-turn", name });

/** A store that writes back all it had read when a call began: two changes under way together leave one of them undone. */
function wholeStore() {
  let items: Record<string, string> = {};
  const seen = { together: 0, most: 0 };
  const call = async <T>(fn: (all: Record<string, string>) => T, write = true): Promise<T> => {
    seen.most = Math.max(seen.most, ++seen.together);
    const all = { ...items };
    const out = fn(all);
    await Bun.sleep(2);
    if (write) items = all;
    seen.together--;
    return out;
  };
  const store = {
    get: (o: { name: string }) => call((all) => all[o.name] ?? null, false),
    set: (o: { name: string; value: string }) => call((all) => { if (o.value === "") delete all[o.name]; else all[o.name] = o.value; }),
    delete: (o: { name: string }) => call((all) => { const had = o.name in all; delete all[o.name]; return had; }),
  } as unknown as SecretsCalls;
  return { store, seen, names: () => Object.keys(items).sort() };
}

describe("the credential store's calls, in turn", () => {
  test("removals and writes asked for together all hold, and each removal says whether something was there", async () => {
    const w = wholeStore();
    const s = inTurn(() => w.store, 1);
    await Promise.all(["one", "two", "three"].map((n) => s.set({ ...at(n), value: `dummy-${n}` })));
    expect(w.names()).toEqual(["one", "three", "two"]);
    const said = await Promise.all([s.delete(at("one")), s.get(at("three")), s.delete(at("two")), s.delete(at("none")), s.set({ ...at("four"), value: "dummy-four" })]);
    expect(said).toEqual([true, "dummy-three", true, false, undefined] as never);
    expect(w.names()).toEqual(["four", "three"]);
    expect(w.seen.most).toBe(1);
  });

  test("a change the store didn't keep is made again; an empty value removes", async () => {
    const w = wholeStore();
    let lost = 2;
    const forgets = { ...w.store, delete: async (o: { service: string; name: string }) => (lost-- > 0 ? true : w.store.delete(o)) } as SecretsCalls;
    const s = inTurn(() => forgets, 1);
    await s.set({ ...at("one"), value: "dummy-one" });
    expect(await s.delete(at("one"))).toBe(true);
    expect(w.names()).toEqual([]);
    await s.set({ ...at("one"), value: "dummy-one" });
    await s.set({ ...at("one"), value: "" });
    expect(w.names()).toEqual([]);
  });

  test("a removal that never holds is said, with no value in the words, and the next call still runs", async () => {
    const w = wholeStore();
    let tries = 0;
    const s = inTurn(() => ({ ...w.store, delete: async () => { tries++; return true; } }) as SecretsCalls, 1);
    await s.set({ ...at("one"), value: "dummy-one" });
    const e = await s.delete(at("one")).catch((x: unknown) => x as Error & { code?: string });
    expect((e as { code?: string }).code).toBe("busy");
    expect((e as Error).message).not.toContain("dummy");
    expect(tries).toBe(CHANGE_TRIES);
    expect(await s.get(at("one"))).toBe("dummy-one");
  });

  test("a call that never answers holds the others up only for its turn", async () => {
    const w = wholeStore();
    const s = inTurn(() => ({ ...w.store, get: (o: { service: string; name: string }) => (o.name === "stuck" ? new Promise(() => {}) : w.store.get(o)) }) as SecretsCalls, 1, 30);
    void s.get(at("stuck"));
    await s.set({ ...at("one"), value: "dummy-one" });
    expect(w.names()).toEqual(["one"]);
  });
});
