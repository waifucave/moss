import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateManifest } from "@waifucave/moss-plugin-sdk";
import { MODEL_FORMATS, modelFormatOf, modelFormatOfMediaType } from "../shared/formats";
import { sceneKey } from "../shared/contract";
import { sha1Hex } from "../shared/key";
import { ModelPreview, ScenePanel } from "../client";
import * as host from "../host/index";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "moss.json"), "utf8"));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const vrm = JSON.parse(readFileSync(join(root, "../moss/plugins/vrm/package.json"), "utf8"));

describe("moss.json", () => {
  test("a top-level plugin with no findings from the core's validator", () => {
    const report = validateManifest(readFileSync(join(root, "moss.json"), "utf8"), { folderName: basename(root), bundled: true, file: "moss.json" });
    expect(report.issues.map((i) => `${i.severity} ${i.code} ${i.path}: ${i.message}`)).toEqual([]);
    expect(manifest.id).toBe("scene");
    expect(manifest.name).toBe("3D");
    expect(pkg.name).toBe("@waifucave/moss-plugin-scene");
  });

  test("a panel keyed scene for sessions and bots, and a preview for model/*, naming components it exports; the host entry exists", () => {
    const ui = manifest.contributes.ui as { spot: string; key: string; component: string; title?: string; when?: unknown }[];
    expect(ui.map((e) => [e.spot, e.key, e.component])).toEqual([["panel", "scene", "ScenePanel"], ["file.preview", "model/*", "ModelPreview"]]);
    expect(ui[0]).toMatchObject({ title: "3D", when: { session: ["coding", "bot"] } });
    expect(typeof ScenePanel).toBe("function");
    expect(typeof ModelPreview).toBe("function");
    expect(existsSync(join(root, manifest.host.entry))).toBe(true);
    expect(existsSync(join(root, manifest.contributes.mcpServers.scene.instructions))).toBe(true);
    expect(manifest.contributes.mcpServers.scene).toMatchObject({ type: "host", tools: { "*": "on-demand" } });
    // No file access here: opening and saving model files is the 3D files plugin's, reached through points.
    expect(manifest.capabilities).toEqual(["shell.control"]);
    expect(Object.keys(manifest.contributes)).toContain("scene-files.scenes");
    expect(Object.keys(manifest.host.declares)).toEqual(["scene.models"]);
  });

  test("three and three-vrm are at the vrm plugin's pins, and nothing else third-party but react and zod", () => {
    for (const dep of ["three", "@pixiv/three-vrm"]) expect(pkg.dependencies[dep]).toBe(vrm.dependencies[dep]);
    expect(Object.keys(pkg.dependencies).sort()).toEqual(["@pixiv/three-vrm", "@waifucave/moss-plugin-sdk", "react", "react-dom", "three", "zod"]);
  });
});

describe("the contract", () => {
  test("the storage key is valid for the store whatever the id holds, and differs by kind and id", () => {
    expect(sha1Hex("abc")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
    expect(sha1Hex("")).toBe("da39a3ee5e6b4b0d3255bfef95601890afd80709");
    const long = `${"x".repeat(100)}/y`;
    for (const k of [sceneKey({ session: "s_1" }), sceneKey({ bot: "b:1/2" }), sceneKey({ session: long })]) {
      expect(k).toMatch(/^scene\.[sb]\.[A-Za-z0-9_-]{1,60}-[0-9a-f]{10}$/);
      expect(k.length).toBeLessThanOrEqual(128);
    }
    expect(sceneKey({ session: "a" })).not.toBe(sceneKey({ bot: "a" }));
    expect(sceneKey({ session: "a/b" })).not.toBe(sceneKey({ session: "a:b" }));
  });

  test("every model type has a model/* media type, found by its path and by its type", () => {
    for (const f of MODEL_FORMATS) {
      expect(f.mediaType.startsWith("model/")).toBe(true);
      expect(modelFormatOf(`home/Mac/x.${f.ext.toUpperCase()}`)).toBe(f);
      expect(modelFormatOfMediaType(f.mediaType)).toBe(f);
    }
    expect(modelFormatOf("home/Mac/readme.md")).toBeUndefined();
    expect(modelFormatOf("home/Mac.glb/readme")).toBeUndefined();
  });
});

/** An in-memory stand-in for the parts of the plugin API the stub uses. */
function fakeApi() {
  const store = new Map<string, unknown>();
  const sent: { event: string; data: unknown }[] = [];
  const api = {
    storage: { synced: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, JSON.parse(JSON.stringify(v))); } } },
    ui: { send: (event: string, data?: unknown) => { sent.push({ event, data }); } },
  };
  return { api: api as never, store, sent };
}

describe("the host stub", () => {
  test("get is an empty scene; apply saves it, announces it, and a refusal saves and announces nothing", async () => {
    const { api, store, sent } = fakeApi();
    await host.start(api);
    expect(await host.ui.get({ session: "s1" })).toEqual({ doc: { v: 1, rev: 0, next: 1, nodes: [] } });
    const ok = await host.ui.apply({ session: "s1", op: { op: "add", kind: { type: "primitive", shape: "sphere" } } });
    expect(ok).toMatchObject({ ok: true, id: "n1" });
    expect((store.get(sceneKey({ session: "s1" })) as { rev: number }).rev).toBe(1);
    expect(sent.map((m) => m.event)).toEqual(["scene-changed"]);
    expect((await host.ui.get({ session: "s1" })).doc.nodes).toHaveLength(1);
    const no = await host.ui.apply({ session: "s1", op: { op: "remove", ref: "nope" } });
    expect(no).toMatchObject({ ok: false });
    expect(sent).toHaveLength(1);
    expect((await host.ui.get({ session: "s2" })).doc.nodes).toHaveLength(0);
    await host.stop();
  });

  test("a call with no session or bot is refused; an answer resolves the request it names", async () => {
    const { api, sent } = fakeApi();
    await host.start(api);
    await expect(host.ui.get({})).rejects.toThrow(/session or a bot/);
    const asked = host.ask(api, "scene-snapshot", { scope: { session: "s1" } }, 2_000);
    const id = (sent[0]!.data as { id: string }).id;
    host.ui.snapshotDone({ id, png: "AAAA" });
    expect(await asked).toEqual({ id, png: "AAAA" });
    await host.stop();
  });
});
