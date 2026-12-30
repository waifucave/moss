// The document a bot's character is drawn in (src/main/figures.ts): who gets one, what it is served, and what its frame may ask.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Figures, headOf, Pace } from "../src/main/figures";

const home = mkdtempSync(join(tmpdir(), "mf-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const fox = join(home, "fox"), assets = join(home, "assets"), own = join(home, "plugin-data", "acme", "kit", "shared", "own");
for (const d of [join(fox, "art"), assets, own]) mkdirSync(d, { recursive: true });
writeFileSync(join(fox, "art", "fox.moc3"), "model");
writeFileSync(join(fox, "moss.json"), "{}");
writeFileSync(join(assets, "frame.js"), "run()");
writeFileSync(join(own, "hero.moc3"), "mine");
mkdirSync(join(assets, "_moss"), { recursive: true });
writeFileSync(join(assets, "_moss", "sdk-ui.js"), "sdk()");
for (const [f, text] of [["client.js", "part()"], ["client.css", ".x{}"], ["secret.js", "no()"]] as const) writeFileSync(join(home, f), text);

const view = (id: string, ui: Record<string, unknown>[], more: Record<string, unknown> = {}) => ({
  pluginId: id, name: id, treeHash: `sha256:${"a".repeat(64)}`, source: "bundled", layer: id.startsWith("moss/") ? "moss" : id.replace("/", "--"), assetBase: home, clientEntry: "client.js", css: ["client.css"], ui, themes: [], locales: [], bots: "all", ...more });
const renderer = (id: string, format: string, source = "bundled") => view(id, [{ spot: "acme.kit.renderer", key: format, component: "Draw", id: format }], { source });
const plugins = [
  view("acme/kit", [{ spot: "panel", id: "p", component: "P" }, { spot: "bot.head", id: "head", component: "Head", size: "size", declares: { "acme.kit.renderer": { shape: "keyed" } } }]), renderer("moss/live2d", "live2d"), renderer("acme/spine", "spine", "local"),
  view("acme/fox", [], { source: "local", assetBase: fox, clientEntry: undefined, css: undefined, dataFiles: [{ folder: "art", kinds: [{ ext: [".moc3"], type: "binary", maxBytes: 1000 }] }] }),
] as never[];
const picked: Record<string, { value: string; idle?: true }> = { juniper: { value: "small" } };
const client = { request: async (method: string, p: { id?: string }) => (method === "plugin.ui" ? { plugins } : { plugins: [{ pluginId: "acme/kit", settings: [{ key: "size", ...(picked[p.id!] ?? { value: "small", idle: true }) }] }] }) };
const make = () => new Figures({ client: () => client as never, token: () => "t", home, assets, version: "1", window: () => ({ webContents: contents }) as never });
const contents = { mainFrame: {} };
const get = (f: Figures, src: string, path: string) => f.serve(new Request(new URL(path, src)), { "X-Content-Type-Options": "nosniff" });

test("a bot with a character gets a document, one without gets none and keeps its face", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))?.src;
  expect(src).toMatch(/^moss-figure:\/\/[0-9a-f-]{36}\/$/);
  expect(await f.open("kite", undefined, "en")).toBeUndefined();
  // Who draws there is read from the plugins' own entries, a renderer that isn't MOSS's among them.
  const head = headOf(plugins, [{ pluginId: "acme/kit", settings: [{ key: "size", value: "large" }] }], "en")!;
  expect([head.head.plugin, head.head.component, head.size, head.parts.map((p) => [p.plugin, p.key])]).toEqual(["acme/kit", "Head", "large", [["moss/live2d", "live2d"], ["acme/spine", "spine"]]]);
  expect(headOf([], [], "en")).toBeUndefined();
  // Asked again it is the same one, larger or smaller; after the engine was gone it is another, whose parts follow the engine anew.
  picked.juniper = { value: "medium" };
  expect(await f.open("juniper", src, "en")).toEqual({ src: src!, size: "medium" });
  f.disconnect();
  expect((await f.open("juniper", src, "en"))?.src).not.toBe(src!);
});

test("it is served its own page, the parts' own clients, the character's files by their declared kinds, and the person's own models; nothing else", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))!.src;
  const page = get(f, src, "/");
  expect([page.status, page.headers.get("content-security-policy")?.includes("frame-ancestors moss-app://app")]).toEqual([200, true]);
  expect(await get(f, src, "/frame.js").text()).toBe("run()");
  expect(await get(f, src, "/_t/acme%2Ffox/art/fox.moc3").text()).toBe("model");
  expect(await get(f, src, "/_d/acme%2Fkit/own/hero.moc3").text()).toBe("mine");
  expect(await get(f, src, "/_p/acme%2Fkit/client.js").text()).toBe("part()");
  expect(await get(f, src, "/_p/moss%2Flive2d/client.css").text()).toBe(".x{}");
  expect(await get(f, src, "/_moss/sdk-ui.js").text()).toBe("sdk()");
  for (const path of ["/_p/acme%2Fkit/secret.js", "/_p/acme%2Ffox/client.js", "/_t/acme%2Ffox/moss.json", "/_t/nobody/art/fox.moc3", "/_d/acme%2Ffox/own/hero.moc3", "/else"]) expect(get(f, src, path).status).toBe(404);
  f.drop(src);
  expect([f.has(src), get(f, src, "/").status]).toEqual([false, 404]);
});

test("only the frame in the window's page asks, and only the calls of the plugins that draw there", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))!.src;
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  f.wire({ handle: (name: string, fn: never) => { handlers.set(name, fn); } } as never);
  const frame = { url: src, parent: contents.mainFrame, detached: false }, from = (senderFrame: unknown) => ({ sender: contents, senderFrame });
  expect(handlers.get("moss:figure-info")!(from(frame))).toMatchObject({ bot: "juniper", head: { plugin: "acme/kit" }, parts: [{ plugin: "moss/live2d", key: "live2d" }, { plugin: "acme/spine" }] });
  expect(() => handlers.get("moss:figure-info")!(from({ ...frame, parent: {} }))).toThrow();
  expect(() => handlers.get("moss:figure-info")!(from({ ...frame, url: "moss-app://app/" }))).toThrow();
  expect(() => handlers.get("moss:figure-api")!(from(frame), "acme/fox", "plugin.layer.call", {})).toThrow("Unknown request");
  expect(() => handlers.get("moss:figure-api")!(from(frame), "moss/live2d", "plugin.install", {})).toThrow("Unknown request");
});

test("a plugin's calls go on in their order, only so many at a time, and another plugin's don't wait for them", async () => {
  const pace = new Pace(3, 200), from = performance.now(), went: [string, number][] = [];
  const go = (plugin: string, name: string) => pace.turn(plugin).then(() => { went.push([name, performance.now() - from]); });
  await Promise.all([...["1", "2", "3", "4", "5", "6", "7"].map((n) => go("acme/kit", n)), go("acme/spine", "other")]);
  const own = went.filter(([n]) => n !== "other");
  expect(own.map(([n]) => n)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  for (let i = 3; i < own.length; i++) expect(own[i]![1] - own[i - 3]![1]).toBeGreaterThan(180);
  expect(went.findIndex(([n]) => n === "other")).toBeLessThan(4);
});
