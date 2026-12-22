import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import { previewShard } from "@waifucave/moss-plugin-sdk/daybreak";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

test("the three paths reflect installed provider methods", async () => {
  const { supportsPath } = await import("@waifucave/moss-plugin-sdk/daybreak");
  const rows = [{ auth: [{ method: "oauth-pkce" }] }, { auth: [{ method: "api-key" }] }, { auth: [], local: { running: true, models: 1 } }];
  for (const [i, path] of (["sign", "key", "local"] as const).entries()) {
    expect(rows.filter(row => supportsPath(row, path))).toEqual([rows[i]!]);
  }
});

test("the second app skips only working choices and offers repair for expired sign-ins", async () => {
  const { sharedStep } = await import("@waifucave/moss-plugin-sdk/daybreak");
  const ready = { ready: true, providers: ["studio"], default: { model: "studio/text" } };
  expect(sharedStep(ready, true, true)).toBe("done");
  expect(sharedStep(ready, true, false)).toBe("level");
  expect(sharedStep(ready, false, true)).toBe("model");
  expect(sharedStep({ ...ready, signedOut: "studio/text" }, true, true)).toBe("providers");
  expect(sharedStep({ ...ready, local: { studio: 0 } }, true, true)).toBe("providers");
});

test("every still shard preserves the SVG group after the reduced motion rule", () => {
  for (const mood of ["thinking", "working", "asleep", "done"] as const) {
    const img = document.createElement("img");
    previewShard(img, undefined, mood, true);
    const xml = decodeURIComponent(img.src.split(",")[1]!);
    expect(xml).toContain('</style><g class="');
    expect(xml).toContain(" 1 paused");
    expect(xml).not.toContain("class= paused");
    expect(new DOMParser().parseFromString(xml, "image/svg+xml").querySelectorAll("path.p").length).toBeGreaterThan(2);
  }
});
