// Row 1.85 (ui `file.preview`): a plugin fills the keyed spot, and the shell's own resolver picks it for the media types it
// names and for no other, as the spot's catalog entry says (keyed by media type; `image/*`).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SPOTS } from "../../packages/plugin-sdk/src/catalogs/spots";
import { validateManifest } from "../../packages/plugin-sdk/src/manifest/validate";
import { resolveSpot, type TestEntry as UiEntry } from "../../packages/plugin-sdk/src/ui/testing";

const dir = join(import.meta.dir, "fixtures", "acceptance-preview");
const manifest = JSON.parse(readFileSync(join(dir, "moss.json"), "utf8"));

test("the fixture is a valid manifest that fills file.preview for image/*", () => {
  const report = validateManifest(manifest);
  expect([report.ok, report.issues]).toEqual([true, []]);
  expect(report.manifest?.contributes?.ui?.[0]).toEqual({ spot: "file.preview", key: "image/*", component: "ImagePreview" });
  expect(SPOTS.find((s) => s.name === "file.preview")?.shape).toBe("keyed");
  expect(readFileSync(join(dir, "client", "index.tsx"), "utf8")).toContain("export function ImagePreview");
});

test("the resolver gives its entry to an image of any type, and nothing to a text file", () => {
  const entry: UiEntry = { pluginId: "acceptance-preview", id: "file.preview", spot: "file.preview", key: "image/*", component: "ImagePreview", source: "installed", enabledAt: 1 };
  const pick = (type: string) => resolveSpot("file.preview", { shape: "keyed" }, [entry], {}, type).entries.map((e) => e.component);
  expect(pick("image/png")).toEqual(["ImagePreview"]);
  expect(pick("image/svg+xml")).toEqual(["ImagePreview"]);
  expect(pick("text/plain")).toEqual([]);
});

// Row 1.85b (ui `file.open`): a file type with no preview is not a dead end in Files: a plugin names the extensions it opens, and the
// Files panel offers "Open in <its panel's title>" for a file with that extension and for no other.
test("the fixture offers to open .acme files, and the resolver lists it for that extension only", () => {
  const spot = SPOTS.find((s) => s.name === "file.open");
  expect(spot?.shape).toBe("list");
  const ui = validateManifest(manifest).manifest?.contributes?.ui ?? [];
  const open = ui.find((u) => u.spot === "file.open") as { title: string; extensions: string[]; component: string } | undefined;
  expect(open).toMatchObject({ title: "Acceptance panel", extensions: ["acme"], component: "OpenInPanel" });
  expect(readFileSync(join(dir, "client", "index.tsx"), "utf8")).toContain("export function OpenInPanel");
  expect(spot?.fields.safeParse(open).success).toBe(true);
  const entry: UiEntry = { pluginId: "acceptance-preview", id: "open-acme", spot: "file.open", component: "OpenInPanel", fields: { title: open!.title, extensions: open!.extensions }, source: "installed", enabledAt: 1 };
  const offered = (path: string) => {
    const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
    return resolveSpot("file.open", { shape: "list" }, [entry], {}).entries.filter((e) => (e.fields?.extensions as string[]).includes(ext)).map((e) => `Open in ${(e.fields as { title: string }).title}`);
  };
  expect(offered("proj/design.acme")).toEqual(["Open in Acceptance panel"]);
  expect(offered("proj/design.png")).toEqual([]);
});
