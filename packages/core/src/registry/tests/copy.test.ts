import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { copyOf } from "../copy";

const SHIPPED = join(import.meta.dir, "../../../../../plugins/moss/plugins");
const manifests = readdirSync(SHIPPED).flatMap((d) => { try { return [JSON.parse(readFileSync(join(SHIPPED, d, "moss.json"), "utf8")) as Record<string, unknown>]; } catch { return []; } });

test("every manifest MOSS ships is copied as structuredClone copies it, and changing the copy leaves the original", () => {
  expect(manifests.length).toBeGreaterThan(200);
  const before = JSON.stringify(manifests);
  const copy = copyOf(manifests);
  expect(copy).toEqual(structuredClone(manifests));
  for (const m of copy) for (const k of Object.keys(m)) { const v = m[k]; if (Array.isArray(v)) v.push("x"); else if (typeof v === "object" && v !== null) (v as Record<string, unknown>).x = 1; m[k] = "changed"; }
  expect(JSON.stringify(manifests)).toBe(before);
});

test("a field left undefined, a field named __proto__, a date, a map and bytes are copied like any other value; a function is refused", () => {
  const odd = { a: undefined, list: [undefined, null, 1], when: new Date(5), map: new Map([["k", { v: 1 }]]), bytes: new Uint8Array([1, 2]), ...(JSON.parse('{"deep":{"__proto__":{"x":1}}}') as object) };
  const copy = copyOf(odd);
  expect(copy).toStrictEqual(structuredClone(odd));
  expect(copy.when).not.toBe(odd.when);
  expect(copy.map.get("k")).not.toBe(odd.map.get("k"));
  const deep = (copy as unknown as { deep: object }).deep;
  expect([Object.keys(deep), Object.getPrototypeOf(deep) === Object.prototype]).toEqual([["__proto__"], true]);
  expect(() => copyOf({ f: () => 1 })).toThrow();
});
