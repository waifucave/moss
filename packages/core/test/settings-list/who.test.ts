// Who may change a setting of the one settings list (G1), row by row.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { changeFor, refusalOf, settingsCallerOf, type SettingsCaller } from "../../src/settings-list/who";

const DEV = "a".repeat(32);
const app: SettingsCaller = { kind: "app" };
const cli: SettingsCaller = { kind: "cli" };
const phone: SettingsCaller = { kind: "phone", device: DEV };
const peer: SettingsCaller = { kind: "peer", device: DEV };

describe("settingsCallerOf", () => {
  test("the app, the person's terminal and a paired phone are callers", () => {
    expect(settingsCallerOf({ kind: "user", client: "app" })).toEqual({ kind: "app" });
    expect(settingsCallerOf({ kind: "user", client: "cli" })).toEqual({ kind: "cli" });
    expect(settingsCallerOf({ kind: "user", client: "ios", device: DEV })).toEqual({ kind: "phone", device: DEV });
    expect(settingsCallerOf({ kind: "user", client: "android", device: DEV })).toEqual({ kind: "phone", device: DEV });
  });

  test("a bot's session, a plugin, the core and the web companion are refused", () => {
    const refused: Caller[] = [
      { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "alpha" },
      { kind: "session", sessionId: "s1", sessionKind: "agent" },
      { kind: "plugin", pluginId: "moss/settings" },
      { kind: "plugin", pluginId: "moss" },
      { kind: "core" },
      { kind: "user", client: "web", device: DEV },
      { kind: "peer", device: DEV, asKind: "user" },
      // A phone with no device the link proved is no phone.
      { kind: "user", client: "ios" },
    ];
    for (const caller of refused) expect(settingsCallerOf(caller)).toBeNull();
  });
});

describe("changeFor", () => {
  test("an open entry is yes for all four callers", () => {
    for (const c of [app, cli, phone, peer]) expect(changeFor("open", c)).toBe("yes");
  });

  test("a here entry is yes on its own environment and here everywhere else", () => {
    expect(changeFor("here", app)).toBe("yes");
    expect(changeFor("here", cli)).toBe("yes");
    expect(changeFor("here", phone)).toBe("here");
    expect(changeFor("here", peer)).toBe("here");
  });

  test("the level is confirm for the app, a phone and another environment, yes for the person's terminal", () => {
    expect(changeFor("level", app)).toBe("confirm");
    expect(changeFor("level", phone)).toBe("confirm");
    expect(changeFor("level", peer)).toBe("confirm");
    expect(changeFor("level", cli)).toBe("yes");
  });

  test("a no entry is no for everyone", () => {
    for (const c of [app, cli, phone, peer]) expect(changeFor("no", c)).toBe("no");
  });
});

describe("refusalOf", () => {
  test("a raise to Fully automatic without confirmed is refused from every caller but the cli on its own environment", () => {
    for (const c of [app, phone, peer]) {
      expect(refusalOf("level", c, { title: "Studio's level", toConfirm: true })).toContain("needs your confirmation");
      expect(refusalOf("level", c, { title: "Studio's level", toConfirm: true, confirmed: false })).not.toBeNull();
    }
    expect(refusalOf("level", cli, { title: "Studio's level", toConfirm: true })).toBeNull();
  });

  test("a raise to Fully automatic with confirmed: true works", () => {
    for (const c of [app, phone, peer]) expect(refusalOf("level", c, { title: "Studio's level", toConfirm: true, confirmed: true })).toBeNull();
  });

  test("lowering, or a raise to a level not marked confirm, needs nothing", () => {
    for (const c of [app, cli, phone, peer]) expect(refusalOf("level", c, { title: "Studio's level" })).toBeNull();
  });

  test("a here entry changed from elsewhere is refused with its hereLine", () => {
    const hereLine = "Do this on Studio";
    expect(refusalOf("here", phone, { title: "Screen viewing", hereLine })).toBe(hereLine);
    expect(refusalOf("here", peer, { title: "Screen viewing", hereLine })).toBe(hereLine);
    expect(refusalOf("here", app, { title: "Screen viewing", hereLine })).toBeNull();
    expect(refusalOf("here", cli, { title: "Screen viewing", hereLine })).toBeNull();
  });

  test("a no entry is refused for everyone, an open one for nobody", () => {
    for (const c of [app, cli, phone, peer]) {
      expect(refusalOf("no", c, { title: "Usage" })).not.toBeNull();
      expect(refusalOf("open", c, { title: "Light or dark" })).toBeNull();
    }
  });

  test("no refusal text says environment", () => {
    const texts = [
      refusalOf("no", app, { title: "Usage" }),
      refusalOf("here", phone, { title: "Screen viewing" }),
      refusalOf("level", phone, { title: "Studio's level", toConfirm: true }),
    ];
    for (const t of texts) expect(t ?? "").not.toMatch(/\bcomputers?\b/i);
  });
});

describe("a rule this MOSS doesn't know", () => {
  test("an unknown rule is changeable only on its own environment: yes from the app and the terminal there, here from a phone or another environment", async () => {
    const { toRule } = await import("../../src/settings-list/service");
    expect(toRule("a-newer-rule")).toBe("here");
    expect(changeFor(toRule("a-newer-rule"), app)).toBe("yes");
    expect(changeFor(toRule("a-newer-rule"), cli)).toBe("yes");
    expect(changeFor(toRule("a-newer-rule"), phone)).toBe("here");
    expect(changeFor(toRule("a-newer-rule"), peer)).toBe("here");
    expect(toRule("open")).toBe("open");
  });
});
