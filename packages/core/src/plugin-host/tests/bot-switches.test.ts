// A bot's switches that open something on the screen: kept on this environment alone, switched on by the person's hand alone, and read as on
// for any bot that is there, whichever of the settings, the bots and the plugin's own half came first.
import { describe, expect, test } from "bun:test";
import type { Manifest } from "@waifucave/moss-plugin-sdk";
import { BOT_PORTRAIT_MAX } from "@waifucave/moss-protocol";
import { FakePluginRegistry } from "../../contracts/fakes/plugin-registry";
import { pluginSettingsSource } from "../../sync/settings";
import { pluginBotSettings } from "../../bots/plugin-bot-settings";
import { memoryPluginSettings, PluginSettings } from "../api/settings";

const PICTURE = "data:image/webp;base64,UklGRg==";
const manifest = {
  manifest: 1, id: "acme", name: "Acme", engines: { moss: "^1.0.0" },
  settings: {
    figure: { type: "string", title: "Figure", scope: "bot", default: "none", about: "look", turnsOn: "shows" },
    shows: { type: "boolean", title: "On the screen", scope: "bot", default: false, here: true, byHand: true, needs: "figure" },
    stays: { type: "boolean", title: "Stays", scope: "bot", default: false, here: true, needs: "shows" },
    picture: { type: "string", title: "Picture", scope: "bot", default: "", hidden: true, here: true, about: "portrait", needs: "figure" },
    general: { type: "boolean", title: "General", default: false, scope: "device" },
  },
} as unknown as Manifest;

function make(bots?: () => readonly string[] | undefined) {
  const registry = new FakePluginRegistry({ plugins: [{ id: "acme", manifest }] } as never), backend = memoryPluginSettings();
  const settings = new PluginSettings({ registry, backend, ...(bots ? { bots } : {}) });
  const some = async () => (await settings.views("acme")).find((v) => v.key === "shows")?.someBot === true;
  const hand = (key: string, value: unknown, bot = "juniper") => settings.setByUser("acme", key, value, bot, { byHand: true });
  return { registry, backend, settings, some, hand, port: pluginBotSettings({ registry, backend, settings: () => settings }) };
}

describe("on the screen", () => {
  test("picked by hand it is switched on here, the first time only", async () => {
    const m = make();
    await m.hand("figure", "fox");
    expect([await m.some(), m.settings.get("acme", "shows", "juniper")]).toEqual([true, true]);
    await m.hand("shows", false);
    await m.hand("figure", "owl");
    expect(await m.some()).toBe(false);
  });
  test("picked by a tool, or by another device, it is the bot's and stands nowhere on the screen; only a hand switches that on", async () => {
    const m = make();
    await m.settings.setByUser("acme", "figure", "fox", "juniper");
    expect([m.settings.get("acme", "figure", "juniper"), await m.some()]).toEqual(["fox", false]);
    await expect(m.settings.setByUser("acme", "shows", true, "juniper")).rejects.toThrow("Only the person");
    expect(() => m.settings.setByPlugin("acme", "shows", true, "juniper")).toThrow("Only the person");
    await m.hand("shows", true);
    expect(await m.some()).toBe(true);
    // Off is anyone's: the plugin's own menu on it, or a tool the person asked.
    m.settings.setByPlugin("acme", "shows", false, "juniper");
    expect(await m.some()).toBe(false);
  });
  test("the settings first and the bots after, or the bots first: the same answer; a bot that is gone counts for nothing", async () => {
    let bots: readonly string[] | undefined;
    const m = make(() => bots);
    await m.hand("figure", "fox");
    expect(await m.some()).toBe(true);
    bots = ["juniper"];
    expect(await m.some()).toBe(true);
    bots = ["kite"];
    expect(await m.some()).toBe(false);
    const later = make(() => ["juniper"]);
    expect(await later.some()).toBe(false);
    await later.hand("figure", "fox");
    expect(await later.some()).toBe(true);
  });
  test("with no figure the switches mean nothing: not shown, and not counted", async () => {
    const m = make();
    const idle = async () => (await m.settings.views("acme", "juniper")).filter((v) => v.idle === true).map((v) => v.key);
    expect(await idle()).toEqual(["shows", "stays", "picture"]);
    await m.hand("figure", "fox");
    expect(await idle()).toEqual([]);
    await m.hand("figure", "none");
    expect([await idle(), await m.some()]).toEqual([["shows", "stays", "picture"], false]);
  });
  test("which figure syncs; whether it is on the screen, and its picture, stay here", async () => {
    const m = make(), source = pluginSettingsSource({ registry: m.registry, backend: m.backend, settings: () => m.settings } as never);
    await m.hand("figure", "fox");
    m.settings.set("acme", "picture", PICTURE, "juniper");
    expect(source.list().map((id) => id.includes("figure"))).toEqual([true]);
  });
});

describe("a bot's picture", () => {
  test("is one of its settings, read for its record, and goes with the figure it was drawn of", async () => {
    const m = make();
    await m.hand("figure", "fox");
    expect(m.port.portrait!("juniper")).toBeUndefined();
    m.settings.layerSet("acme", "picture", PICTURE, "juniper");
    expect(m.port.portrait!("juniper")).toBe(PICTURE);
    await m.hand("figure", "fox");
    expect(m.port.portrait!("juniper")).toBe(PICTURE);
    await m.hand("figure", "owl");
    expect(m.port.portrait!("juniper")).toBeUndefined();
  });
  test("is a small WebP or PNG and nothing else", () => {
    const m = make(), set = (v: unknown) => m.settings.set("acme", "picture", v, "juniper");
    for (const v of ["https://example.com/a.webp", "data:text/html;base64,AAAA", `data:image/webp;base64,${"A".repeat(BOT_PORTRAIT_MAX)}`, 4]) expect(() => set(v)).toThrow();
    set(`data:image/webp;base64,${"A".repeat(BOT_PORTRAIT_MAX - 23)}`);
    set("");
  });
});
