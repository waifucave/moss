// The document a bot's character is drawn in (src/main/figures.ts): who gets one, what it is served, and what its frame may ask.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { figureOf, Figures, renderersOf, sizeOf } from "../src/main/figures";

const home = mkdtempSync(join(tmpdir(), "mf-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const fox = join(home, "fox"), assets = join(home, "assets"), own = join(home, "plugin-data", "moss", "character", "shared", "own");
for (const d of [join(fox, "art"), assets, own]) mkdirSync(d, { recursive: true });
writeFileSync(join(fox, "art", "fox.moc3"), "model");
writeFileSync(join(fox, "moss.json"), "{}");
writeFileSync(join(assets, "frame.js"), "run()");
writeFileSync(join(own, "hero.moc3"), "mine");

const renderer = (id: string, format: string, source = "bundled") => ({ pluginId: id, name: id, source, assetBase: home, ui: [{ spot: "moss.character.renderer", key: format, component: "Draw", id: format }] });
const plugins = [
  { pluginId: "moss/character", name: "Avatar", source: "bundled", assetBase: home, ui: [] }, renderer("moss/live2d", "live2d"), renderer("acme/spine", "spine", "file"),
  { pluginId: "acme/fox", name: "Fox", source: "file", assetBase: fox, ui: [], dataFiles: [{ folder: "art", kinds: [{ ext: [".moc3"], type: "binary", maxBytes: 1000 }] }] },
] as never[];
const picked: Record<string, string> = { juniper: "pack:acme/fox#fox" };
const client = { request: async (method: string, p: { id?: string }) => (method === "plugin.ui" ? { plugins } : { plugins: [{ pluginId: "moss/character", settings: [{ key: "botFigure", value: picked[p.id!] ?? "none" }] }] }) };
const make = () => new Figures({ client: () => client as never, token: () => "t", home, assets, version: "1", window: () => ({ webContents: contents }) as never });
const contents = { mainFrame: {} };
const get = (f: Figures, src: string, path: string) => f.serve(new Request(new URL(path, src)), { "X-Content-Type-Options": "nosniff" });

test("a bot with a character gets a document, one without gets none and keeps its face", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))?.src;
  expect(src).toMatch(/^moss-figure:\/\/[0-9a-f-]{36}\/$/);
  expect(await f.open("kite", undefined, "en")).toBeUndefined();
  expect([figureOf([]), renderersOf(plugins).map((r) => r.format)]).toEqual([undefined, ["live2d"]]);
  // Asked again it is the same one, until the character is another.
  expect(await f.open("juniper", src, "en")).toEqual({ src: src!, size: "small" });
  picked.juniper = "pack:acme/fox#other";
  expect((await f.open("juniper", src, "en"))?.src).not.toBe(src!);
  picked.juniper = "pack:acme/fox#fox";
  expect([sizeOf([]), sizeOf([{ pluginId: "moss/character", settings: [{ key: "botTopSize", value: "large" }] }])]).toEqual(["small", "large"]);
});

test("it is served its own page, the character's files by their declared kinds, and the person's own models; nothing else", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))!.src;
  const page = get(f, src, "/");
  expect([page.status, page.headers.get("content-security-policy")?.includes("frame-ancestors moss-app://app")]).toEqual([200, true]);
  expect(await get(f, src, "/frame.js").text()).toBe("run()");
  expect(await get(f, src, "/_t/acme%2Ffox/art/fox.moc3").text()).toBe("model");
  expect(await get(f, src, "/_d/moss%2Fcharacter/own/hero.moc3").text()).toBe("mine");
  for (const path of ["/_t/acme%2Ffox/moss.json", "/_t/nobody/art/fox.moc3", "/_d/acme%2Ffox/own/hero.moc3", "/else"]) expect(get(f, src, path).status).toBe(404);
  f.drop(src);
  expect([f.has(src), get(f, src, "/").status]).toEqual([false, 404]);
});

test("only the frame in the window's page asks, and only the calls of the avatar plugin and the renderers", async () => {
  const f = make(), src = (await f.open("juniper", undefined, "en"))!.src;
  const handlers = new Map<string, (...a: unknown[]) => unknown>();
  f.wire({ handle: (name: string, fn: never) => { handlers.set(name, fn); } } as never);
  const frame = { url: src, parent: contents.mainFrame, detached: false }, from = (senderFrame: unknown) => ({ sender: contents, senderFrame });
  expect(handlers.get("moss:figure-info")!(from(frame))).toMatchObject({ bot: "juniper", renderers: [{ plugin: "moss/live2d", format: "live2d" }] });
  expect(() => handlers.get("moss:figure-info")!(from({ ...frame, parent: {} }))).toThrow();
  expect(() => handlers.get("moss:figure-info")!(from({ ...frame, url: "moss-app://app/" }))).toThrow();
  expect(() => handlers.get("moss:figure-api")!(from(frame), "acme/fox", "plugin.layer.call", {})).toThrow("Unknown request");
  expect(() => handlers.get("moss:figure-api")!(from(frame), "moss/live2d", "plugin.install", {})).toThrow("Unknown request");
});
