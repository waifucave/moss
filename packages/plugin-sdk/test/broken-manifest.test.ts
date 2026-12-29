// A manifest that is broken is refused with findings, never by a throw: `validateManifest` reads whatever JSON a
// folder holds, and the Plugins page shows what it says.
import { describe, expect, test } from "bun:test";
import { validateManifest } from "../src/manifest/validate";

const base = { manifest: 1, id: "sample-notes", name: "Sample notes", description: "Invented for this test.", version: "1.0.0", engines: { moss: "^1.0.0" } };
const host = { entry: "host/index.ts", process: "own" };
const refused = (manifest: unknown): string[] => {
  const report = validateManifest(manifest);
  expect(report.ok).toBe(false);
  return report.issues.map((i) => i.message);
};

describe("a broken manifest is refused, not thrown", () => {
  test("`auth` that isn't a list", () => {
    for (const auth of [0, true, {}, "x"]) expect(refused({ ...base, auth }).length).toBeGreaterThan(0);
  });

  test("`host.outside` lists that aren't lists", () => {
    for (const key of ["programs", "servers", "spawns", "read"]) {
      for (const value of [0, "git", {}, true]) expect(refused({ ...base, host: { ...host, outside: { [key]: value } } }).length).toBeGreaterThan(0);
    }
  });
});
