// Who may change a setting of the one settings list (G1), row by row.
import { describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import { changeFor, refusalOf, settingsCallerOf, type SettingsCaller } from "../../src/settings-list/who";

const DEV = "a".repeat(32);
const app: SettingsCaller = { kind: "app" };
const cli: SettingsCaller = { kind: "cli" };
const phone: SettingsCaller = { kind: "phone", device: DEV };
const peer: SettingsCaller = { kind: "peer", device: DEV };
const level = (from: "ask-risky" | "automatic" | "read-only", to: "ask-risky" | "automatic" | "read-only") => ({ from, to });

describe("settingsCallerOf", () => {
  test("the app, the person's terminal and a paired phone are callers", () => {
    expect(settingsCallerOf("app", { kind: "user", client: "app" })).toEqual({ kind: "app" });
    expect(settingsCallerOf("cli", { kind: "user", client: "cli" })).toEqual({ kind: "cli" });
    expect(settingsCallerOf("remote", { kind: "user", client: "ios", device: DEV })).toEqual({ kind: "phone", device: DEV });
    expect(settingsCallerOf("remote", { kind: "user", client: "android", device: DEV })).toEqual({ kind: "phone", device: DEV });
  });

  test("a bot's session, a plugin, the core and the web companion are refused", () => {
    const refused: [Parameters<typeof settingsCallerOf>[0], Caller][] = [
      ["cli", { kind: "session", sessionId: "s1", sessionKind: "bot", bot: "alpha" }],
      ["bridge", { kind: "session", sessionId: "s1", sessionKind: "agent" }],
      ["layer", { kind: "plugin", pluginId: "moss/settings" }],
      ["plugin-host", { kind: "plugin", pluginId: "moss" }],
      ["app", { kind: "core" }],
      ["web", { kind: "user", client: "web", device: DEV }],
      ["peer", { kind: "peer", device: DEV, asKind: "user" }],
      // A phone's client on another role is not a phone.
      ["cli", { kind: "user", client: "ios", device: DEV }],
    ];
    for (const [role, caller] of refused) expect(settingsCallerOf(role, caller)).toBeNull();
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
  test("raising to Fully automatic without confirmed is refused, except from the person's terminal", () => {
    for (const c of [app, phone, peer]) {
      expect(refusalOf("level", c, { title: "Studio's level", level: level("ask-risky", "automatic") })).toContain("needs your confirmation");
      expect(refusalOf("level", c, { title: "Studio's level", level: level("ask-risky", "automatic"), confirmed: false })).not.toBeNull();
    }
    expect(refusalOf("level", cli, { title: "Studio's level", level: level("ask-risky", "automatic") })).toBeNull();
  });

  test("raising with confirmed: true goes through", () => {
    for (const c of [app, phone, peer]) expect(refusalOf("level", c, { title: "Studio's level", level: level("read-only", "automatic"), confirmed: true })).toBeNull();
  });

  test("lowering, or choosing the level it has, needs nothing", () => {
    for (const c of [app, cli, phone, peer]) {
      expect(refusalOf("level", c, { title: "Studio's level", level: level("automatic", "read-only") })).toBeNull();
      expect(refusalOf("level", c, { title: "Studio's level", level: level("ask-risky", "ask-risky") })).toBeNull();
    }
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

  test("no refusal text says computer", () => {
    const texts = [
      refusalOf("no", app, { title: "Usage" }),
      refusalOf("here", phone, { title: "Screen viewing" }),
      refusalOf("level", phone, { title: "Studio's level", level: level("ask-risky", "automatic") }),
    ];
    for (const t of texts) expect(t ?? "").not.toMatch(/\bcomputers?\b/i);
  });
});
