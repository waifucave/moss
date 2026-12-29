import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const CAPABILITIES = new Set<string>((JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "..", "..", "..", "packages", "plugin-sdk", "generated", "catalog.json"), "utf8")) as { capabilities: { name: string }[] }).capabilities.map((c) => c.name));

describe("moss.json (spec §5.9, format 1)", () => {
  test("a child of `moss`: no id of its own, a name, format 1, its client entry and a plugin-API range", () => {
    expect(manifest.manifest).toBe(1);
    expect(manifest.id).toBeUndefined();
    expect(manifest.name).toBe("Screen");
    expect(existsSync(join(root, manifest.client.entry))).toBe(true);
    expect(typeof manifest.engines?.moss).toBe("string");
  });

  test("fills the panel spot keyed screen and the end of a conversation, and asks for the screen's streams, the person's environments and the sessions, nothing more", () => {
    expect(manifest.capabilities).toEqual(["screen.remote", "computers.read", "sessions.read"]);
    expect(manifest.contributes.ui).toEqual([{ spot: "panel", key: "screen", icon: "assets/panel.svg", title: "Screen", component: "ScreenPanel" }, { spot: "conversation.end", id: "computer-in-use", component: "ComputerInUse" }]);
    for (const c of manifest.capabilities) expect(CAPABILITIES.has(c)).toBe(true);
  });

  test("the entry exports the component the manifest names, and imports no CSS (client.css lists it)", async () => {
    const entry = await import(join(root, manifest.client.entry));
    for (const ui of manifest.contributes.ui) expect(typeof entry[ui.component]).toBe("function");
    for (const css of manifest.client.css) expect(existsSync(join(root, css))).toBe(true);
    expect(readFileSync(join(root, manifest.client.entry), "utf8")).not.toMatch(/import\s+["'][^"']+\.css["']/);
  });

  test("the package is named for the child, and the viewer plugin id the session names is the child's id", async () => {
    expect(pkg.name).toBe("@waifucave/moss-plugin-screen-view");
    expect(pkg.private).toBe(true);
    const { VIEWER_PLUGIN } = await import(join(root, "client", "session.ts"));
    expect(VIEWER_PLUGIN).toBe("moss/screen-view");
  });
});
