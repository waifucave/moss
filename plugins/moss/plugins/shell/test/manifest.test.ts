import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(import.meta.dir, "..");

/** The findings the core's validator reports for this bundled part's manifest (a child of the bundled `moss` plugin). */
function manifestFindings(dir: string): string[] {
  const report = validateManifest(readFileSync(join(dir, "moss.json"), "utf8"), { folderName: basename(dir), parent: { id: "moss", namespace: "moss" }, bundled: true, file: "moss.json" });
  return report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`);
}
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** The capability catalog's names (the SDK's generated catalog, so a capability the catalog adds is known here at once). */
const CAPABILITIES = new Set<string>((JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "..", "..", "packages", "plugin-sdk", "generated", "catalog.json"), "utf8")) as { capabilities: { name: string }[] }).capabilities.map((c) => c.name));

describe("moss.json (spec §5.9, format 1)", () => {
  test("a child of `moss`: no id of its own, a name, format 1", () => {
    expect(manifest.manifest).toBe(1);
    expect(manifest.id).toBeUndefined();
    expect(typeof manifest.name).toBe("string");
    expect(manifest.name.length).toBeGreaterThan(0);
  });

  test("its client entry exists, and a plugin with code names its plugin-API range", () => {
    expect(existsSync(join(root, manifest.client.entry))).toBe(true);
    expect(typeof manifest.engines?.moss).toBe("string");
  });

  test("asks only for capabilities the spec defines", () => {
    for (const c of manifest.capabilities ?? []) {
      expect(CAPABILITIES.has(c) || c.startsWith("call:") || c.startsWith("network:")).toBe(true);
    }
  });

  test("the package is named for the child", () => {
    expect(pkg.name).toBe("@waifucave/moss-plugin-shell");
    expect(pkg.private).toBe(true);
  });

  test("client.css names stylesheets that exist, and the entry imports none (lane B: they load before the components)", () => {
    expect(manifest.client.css.length).toBeGreaterThan(0);
    for (const css of manifest.client.css) expect(existsSync(join(root, css))).toBe(true);
    expect(readFileSync(join(root, manifest.client.entry), "utf8")).not.toMatch(/import\s+["'][^"']+\.css["']/);
  });

  test("each ui entry names a component the entry exports, and declares spots with props", async () => {
    const entry = await import(join(root, manifest.client.entry));
    for (const ui of manifest.contributes.ui) {
      expect([ui.component, typeof entry[ui.component]]).toEqual([ui.component, "function"]);
      for (const [name, decl] of Object.entries(ui.declares ?? {})) {
        expect([name, typeof (decl as { props?: unknown }).props]).toEqual([name, "object"]);
      }
    }
  });

  test("the window's own entry declares every spot the shell draws in it: a side chat and an agent's transcript stand in its panel, with their conversation and box", () => {
    const drawn = readdirSync(join(root, "client")).filter((f) => f.endsWith(".tsx")).flatMap((f) => [...readFileSync(join(root, "client", f), "utf8").matchAll(/<Spot\b[^>]*?\bname="([^"]+)"/g)].map((m) => m[1]!));
    expect(drawn).toContain("conversation");
    // The corner is a main tab's alone, which is an entry of its own.
    const own = Object.keys(manifest.contributes.ui.find((ui: { spot: string }) => ui.spot === "app.root").declares);
    expect([...new Set(drawn)].filter((name) => name !== "session.corner" && !own.includes(name))).toEqual([]);
  });

  test("lane B's validator finds nothing it would report, loaded as a bundled part of moss", () => {
    expect(manifestFindings(root)).toEqual([]);
  });
});
