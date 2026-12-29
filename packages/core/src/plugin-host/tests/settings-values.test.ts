// A plugin's values as its file holds them, through edits by hand and changes that meet: over an in-memory registry record.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { filePluginSettings, PluginSettings } from "../api/settings";

const temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

const FIELDS = {
  lines: { type: "number", title: "Lines", default: 3, min: 1, max: 9 }, loud: { type: "boolean", title: "Loud", default: false }, place: { type: "string", title: "Place", default: "eu" },
  tint: { type: "color", title: "Tint" }, size: { type: "enum", title: "Size", options: ["s", "m"], default: "s" }, nick: { type: "string", title: "Nick", scope: "bot", default: "Pip" }, token: { type: "secret", title: "Token" },
};

function values(document: unknown) {
  const home = mkdtempSync(join(tmpdir(), "moss-plugin-values-")), file = join(home, "settings", "plugins", "notes.json");
  temps.push(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(document));
  const secrets = new MemorySecretStore();
  const settings = new PluginSettings({ registry: { get: () => ({ id: "notes", name: "Notes", manifest: { settings: FIELDS } }) as never }, backend: filePluginSettings(home), secrets });
  return { settings, secrets, kept: () => JSON.parse(readFileSync(file, "utf8")) as { account: Record<string, unknown> } };
}

describe("a plugin's values", () => {
  test("a value of the wrong kind or out of range in the file reads as the default, for the plugin and on its page, and the others stand", async () => {
    const v = values({ account: { lines: "7", loud: "yes", place: 5, tint: "red", size: "xl" }, device: {}, bot: { alpha: null } });
    const read = Object.fromEntries(["lines", "loud", "place", "tint", "size"].map((k) => [k, v.settings.get("notes", k)]));
    expect(read).toEqual({ lines: 3, loud: false, place: "eu", tint: undefined, size: "s" });
    expect(v.settings.get("notes", "nick", "alpha")).toBe("Pip");
    const shown = Object.fromEntries((await v.settings.views("notes", "alpha")).map((x) => [x.key, x.value]));
    expect(shown).toMatchObject({ lines: 3, loud: false, place: "eu", size: "s" });
    v.settings.set("notes", "nick", "ピップ", "alpha");
    expect(v.settings.get("notes", "nick", "alpha")).toBe("ピップ");
    v.settings.set("notes", "lines", 8);
    expect(v.settings.get("notes", "lines")).toBe(8);
    expect(v.kept().account).toMatchObject({ lines: 8, loud: "yes" });
  });

  test("a change made while a field that became a secret is moved to the secret store is kept", async () => {
    const v = values({ account: { token: "test-value-1", place: "eu" }, device: {}, bot: {} });
    const store = v.secrets.set.bind(v.secrets);
    v.secrets.set = async (...a) => { v.settings.set("notes", "place", "日本"); return store(...a); };
    expect(await v.settings.scrubSecrets("notes")).toEqual(["token"]);
    expect(v.settings.get("notes", "place")).toBe("日本");
    expect(v.kept().account).toEqual({ place: "日本" });
  });
});
