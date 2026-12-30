// The one settings list's methods (G1): who may call them, as ordinary rows.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { LINK_FEATURE_SETTINGS, MOSS_ERR } from "@waifucave/moss-protocol";
import { mountSettingsLink, settingsListMethods } from "../../src/settings-list/rpc";
import type { SettingsList } from "../../src/settings-list/service";

const DEV = "d".repeat(32);
const fake = {
  list: async () => [],
  choiceList: async () => ({ choices: [] }),
  icon: async () => null,
  set: async () => ({ applied: true, entry: {} }),
  peerSet: async () => ({ applied: true, entry: {} }),
  peerChoices: async () => ({ choices: [] }),
} as unknown as SettingsList;

const call = async (method: string, params: unknown, caller: Caller): Promise<unknown> => {
  const h = settingsListMethods(() => fake)[method]!;
  return h(params, { caller }).then(() => "ok", (e: { code?: number }) => e.code);
};

describe("settings.list, settings.choices, settings.icon and settings.set", () => {
  const params: Record<string, unknown> = { "settings.list": {}, "settings.choices": { computer: "Studio", list: "models" }, "settings.icon": { computer: "Studio", id: "opensky:com.apple.TextEdit" }, "settings.set": { computer: "Studio", id: "ui.appearance", value: "dark" } };

  test("work for the app, the person's terminal and a paired phone", async () => {
    for (const method of Object.keys(params)) {
      for (const caller of [{ kind: "user", client: "app" }, { kind: "user", client: "cli" }, { kind: "user", client: "ios", device: DEV }] as Caller[]) {
        expect([method, caller.kind, await call(method, params[method], caller)]).toEqual([method, caller.kind, "ok"]);
      }
    }
  });

  test("a change made at another of the person's environments is judged as that one's, whichever place there it came from", async () => {
    const by: unknown[] = [];
    const h = settingsListMethods(() => ({ ...fake, set: async (c: unknown) => { by.push(c); return { applied: true, entry: {} }; } }) as unknown as SettingsList)["settings.set"]!;
    for (const caller of [{ kind: "user", client: "app" }, { kind: "user", client: "ios", device: "e".repeat(32) }] as Caller[]) await h(params["settings.set"], { caller, from: { device: DEV } });
    await expect(h(params["settings.set"], { caller: { kind: "core" }, from: { device: DEV } })).rejects.toMatchObject({ code: MOSS_ERR.NOT_THE_USER });
    expect(by).toEqual([{ kind: "peer", device: DEV }, { kind: "peer", device: DEV }]);
  });

  test("the settings file opens in the person's editor; with nothing set yet, it says so", async () => {
    const opened: string[] = [];
    const press = (path: string) => settingsListMethods(() => fake, { path, open: async (p) => void opened.push(p) })["settings.openFile"]!({}, { caller: { kind: "user", client: "app" } });
    expect(await press(import.meta.path)).toEqual({ ok: true });
    expect(opened).toEqual([import.meta.path]);
    await expect(press("/no/such/settings.json")).rejects.toThrow("Nothing is set on this environment yet");
  });

  test("are refused to a bot's session, a plugin, the core, the web companion and another environment's peer.call", async () => {
    const refused: Caller[] = [
      { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "alpha" },
      { kind: "plugin", pluginId: "moss/settings" },
      { kind: "core" },
      { kind: "user", client: "web", device: DEV },
      { kind: "peer", device: DEV, asKind: "user" },
    ];
    for (const method of Object.keys(params)) for (const caller of refused) expect([method, caller.kind, await call(method, params[method], caller)]).toEqual([method, caller.kind, MOSS_ERR.NOT_THE_USER]);
  });
});

describe("the settings link methods", () => {
  test("are served only to a paired environment that runs MOSS and names settings-1", async () => {
    const handlers = new Map<string, (params: unknown, from: string) => unknown>();
    const OLD = "f".repeat(32);
    mountSettingsLink({ handle: (m, fn) => { handlers.set(m, fn); return () => handlers.delete(m); } }, { list: () => fake, isPairedComputer: (d) => d === DEV || d === OLD, peerFeatures: (d) => (d === DEV ? [LINK_FEATURE_SETTINGS] : []) });
    expect(() => handlers.get("settings.set")!({ id: "x", value: 1 }, OLD)).toThrow("older");
    expect([...handlers.keys()].sort()).toEqual(["settings.choices", "settings.icon", "settings.set", "settings.setSecret"]);
    expect(await Promise.resolve(handlers.get("settings.set")!({ id: "x", value: 1 }, DEV))).toEqual({ applied: true, entry: {} });
    expect(() => handlers.get("settings.set")!({ id: "x", value: 1 }, "e".repeat(32))).toThrow("isn't paired");
    expect(() => handlers.get("settings.setSecret")!({}, "e".repeat(32))).toThrow("isn't paired");
    expect(() => handlers.get("settings.choices")!({ list: "models" }, "e".repeat(32))).toThrow("isn't paired");
  });
});
