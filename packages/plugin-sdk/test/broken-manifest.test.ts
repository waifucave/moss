// A manifest that is broken is refused with findings, never by a throw: `validateManifest` reads whatever JSON a
// folder holds, and the Plugins page shows what it says.
import { describe, expect, test } from "bun:test";
import { pluginParts } from "../src/manifest/parts";
import { validateManifest } from "../src/manifest/validate";

const base = { manifest: 1, id: "sample-notes", name: "Sample notes", description: "Invented for this test.", version: "1.0.0", engines: { moss: "^1.0.0" } };
const host = { entry: "host/index.ts", process: "own" };
/** JSON may give an object a `toString` key of its own. */
const odd = JSON.parse('{ "toString": 1, "valueOf": 2 }') as unknown;

const refused = (manifest: unknown): string[] => {
  const report = validateManifest(manifest);
  expect(report.ok).toBe(false);
  return report.issues.map((i) => i.message);
};

describe("a broken manifest is refused, not thrown", () => {
  test("`auth` that isn't a list", () => {
    for (const auth of [0, true, {}, "x", odd]) expect(refused({ ...base, auth }).length).toBeGreaterThan(0);
  });

  test("`host.outside` lists that aren't lists", () => {
    for (const key of ["programs", "servers", "spawns", "read"]) {
      for (const value of [0, "git", {}, true, odd]) expect(refused({ ...base, host: { ...host, outside: { [key]: value } } }).length).toBeGreaterThan(0);
    }
  });

  test("an object with a `toString` key where a name belongs, and the finding shows it", () => {
    expect(refused({ ...base, host: { ...host, outside: { programs: [odd] } } }).join("\n")).toContain(`"{"toString":1,"valueOf":2}" isn't a program`);
    expect(refused({ ...base, host: { ...host, outside: { read: [odd] } } }).join("\n")).toContain("isn't a folder it may read");
    expect(refused({ ...base, helper: { of: odd } }).join("\n")).toContain("isn't another plugin's id");
    expect(refused({ ...base, host: { entry: odd }, built: true }).length).toBeGreaterThan(0);
    expect(refused({ ...base, client: { entry: odd }, built: true }).length).toBeGreaterThan(0);
  });

  test("a setting whose type, range or options are objects", () => {
    expect(refused({ ...base, settings: { size: { type: odd, title: "Size", default: 1 } } }).join("\n")).toContain("the default doesn't fit");
    expect(refused({ ...base, settings: { size: { type: "number", title: "Size", min: odd, max: odd, default: 1 } } }).length).toBeGreaterThan(0);
    expect(refused({ ...base, settings: { size: { type: "enum", title: "Size", options: [{ value: odd, title: "One" }], default: "a" } } }).length).toBeGreaterThan(0);
  });

  test("a sign-in whose addresses are objects", () => {
    expect(refused({ ...base, auth: [{ method: "oauth-pkce", authorizeUrl: odd, tokenUrl: odd, clientId: "sample" }] }).length).toBeGreaterThan(0);
  });

  test("a long value is cut in the finding", () => {
    const long = "x y".repeat(400);
    const text = refused({ ...base, host: { ...host, outside: { programs: [long] } } }).join("\n");
    expect(text).toContain(`"${long.slice(0, 80)}…" isn't a program`);
  });
});

describe("the parts of a broken manifest are listed, not thrown", () => {
  test("a locale whose `lang` is an object", () => {
    const parts = pluginParts({ id: "sample-bot", contributes: { bot: { name: "Sample" }, locales: [{ lang: odd, file: "locales/xx.json" }, { lang: "ja", file: "locales/ja.json" }] } });
    expect(parts.inside.map((p) => p.key)).toEqual([`locales:{"toString":1,"valueOf":2}`, "locales:ja"]);
  });
});
