// The user's UI choices: read, changed, checked, and told to the app.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync as makeTemp, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { uiSettingsFile, uiSettingsMethods } from "../ui-settings";

const temps: string[] = [];
const mkdtempSync = (prefix: string): string => {
  const d = makeTemp(prefix);
  temps.push(d);
  return d;
};
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const APP = { caller: { kind: "user", client: "app" } } as never;
const LAYER = (pluginId: string) => ({ caller: { kind: "plugin", pluginId } }) as never;

describe("ui.settings and ui.set", () => {
  test("defaults, a change kept and told to the app, a layer's change refused, overrides checked", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-uiset-"));
    const events: unknown[] = [];
    const m = uiSettingsMethods({ home, emit: (e) => void events.push(e) });
    expect(await m["ui.settings"]!({}, APP)).toEqual({ picks: [], lists: [] });
    expect(await m["ui.set"]!({ patch: { language: "pt-BR", appearance: "dark" } }, APP)).toEqual({ applied: true });
    expect(await m["ui.settings"]!({}, APP)).toEqual({ picks: [], lists: [], language: "pt-BR", appearance: "dark" });
    expect(JSON.parse(readFileSync(uiSettingsFile(home), "utf8")).language).toBe("pt-BR");
    expect(events).toEqual([{ type: "ui_settings_changed", settings: { picks: [], lists: [], language: "pt-BR", appearance: "dark" } }]);
    // The moss tree's layer applies; another layer's change waits for a card.
    expect(await m["ui.set"]!({ patch: { textSize: "large" } }, LAYER("moss/settings"))).toEqual({ applied: true });
    expect((await m["ui.set"]!({ patch: { textSize: "small" } }, LAYER("luna")).catch((e: Error) => e.message)) as string).toContain("card");
    // CSS overrides need the theme cleaner: refused, nothing written.
    expect((await m["ui.set"]!({ patch: { overrides: { css: "body { background: url(https://x) }" } } }, APP).catch((e: Error) => e.message)) as string).toContain("theme cleaner");
    expect(((await m["ui.settings"]!({}, APP)) as { overrides?: unknown }).overrides).toBeUndefined();
    // overrides merge by part (#333's review): a tokens-only patch keeps the stored css.
    expect(await m["ui.set"]!({ patch: { overrides: { css: "" } } }, APP)).toEqual({ applied: true });
    expect(await m["ui.set"]!({ patch: { overrides: { tokens: {} } } }, APP)).toEqual({ applied: true });
    expect(((await m["ui.settings"]!({}, APP)) as { overrides?: unknown }).overrides).toEqual({ css: "", tokens: {} });
  });

  test("one choice this version can't read takes none of the others with it, and stays in the file through a change", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-b2-uiset-")), file = uiSettingsFile(home);
    const m = uiSettingsMethods({ home });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ picks: [], lists: [], language: "ja", appearance: "dark", codeTheme: "aurora", later: { a: 1 } }));
    expect(await m["ui.settings"]!({}, APP)).toEqual({ picks: [], lists: [], language: "ja", appearance: "dark" });
    await m["ui.set"]!({ patch: { textSize: "large" } }, APP);
    expect(await m["ui.settings"]!({}, APP)).toEqual({ picks: [], lists: [], language: "ja", appearance: "dark", textSize: "large" });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ language: "ja", codeTheme: "aurora", later: { a: 1 }, textSize: "large" });
    await m["ui.set"]!({ patch: { codeTheme: "warm" } }, APP);
    expect(JSON.parse(readFileSync(file, "utf8")).codeTheme).toBe("warm");
  });
});
