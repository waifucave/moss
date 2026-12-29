// A manifest that is broken is refused with findings, never by a throw: `validateManifest` reads whatever JSON a
// folder holds, and the Plugins page shows what it says.
import { describe, expect, test } from "bun:test";
import { pluginParts } from "../src/manifest/parts";
import { agentDefinitionsOf, fillsLine, plainLine, validateManifest } from "../src/manifest/validate";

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

describe("words cut for a card are cut between characters", () => {
  const EMOJI = "😀"; // two UTF-16 units

  test("a point's title with an emoji at the 80th unit", () => {
    expect(plainLine(`${"t".repeat(79)}${EMOJI} more`, 80)).toBe("t".repeat(79));
    expect(fillsLine({ by: "Sample", title: `${"t".repeat(79)}${EMOJI} more`, ok: "It lists your notes." }).isWellFormed()).toBe(true);
  });

  test("an agent's name with an emoji at the 80th unit", () => {
    const [agent] = agentDefinitionsOf({ contributes: { agents: [{ id: "helper", name: `${"n".repeat(79)}${EMOJI} more` }] } } as never);
    expect(agent!.name).toBe("n".repeat(79));
  });

  test("a refused value quoted in a finding", () => {
    const text = refused({ ...base, host: { ...host, outside: { programs: [`${"x".repeat(79)}${EMOJI} y`] } } }).join("\n");
    expect(text).toContain(`"${"x".repeat(79)}…" isn't a program`);
  });
});
