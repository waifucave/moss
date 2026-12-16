import { expect, test } from "bun:test";
import { portOf, STATE_KEY, STATE_SETTING, trustPageSays, widthKept } from "./editor-state-step";
import { EDITOR_STATE_BACK_STEP, EDITOR_STATE_SET_STEP, EDITOR_STEPS } from "./editor-step";

test("the two state rows are the editor unit's last two, set before back", () => {
  expect(EDITOR_STEPS.slice(-2)).toEqual([EDITOR_STATE_SET_STEP, EDITOR_STATE_BACK_STEP]);
});

test("a panel frame's port is read from its loopback address only", () => {
  expect(portOf("http://127.0.0.1:51234/?folder=x")).toBe(51234);
  expect(portOf("http://localhost:51234/")).toBeUndefined();
  expect(portOf(undefined)).toBeUndefined();
  expect(portOf("")).toBeUndefined();
});

test("the trust page's header is read as restricted, trusted or unknown, Restricted Mode first", () => {
  expect(trustPageSays("You are in Restricted Mode")).toBe("restricted");
  expect(trustPageSays("In Restricted Mode, some features are disabled because this folder is not trusted.")).toBe("restricted");
  expect(trustPageSays("You trust this folder")).toBe("trusted");
  expect(trustPageSays("Trusted")).toBe("trusted");
  expect(trustPageSays("")).toBe("unknown");
});

test("a side bar width is kept within two pixels, not more", () => {
  expect(widthKept(380, 380)).toBe(true);
  expect(widthKept(380, 382)).toBe(true);
  expect(widthKept(380, 300)).toBe(false);
});

test("the person's setting and keybinding are not keys MOSS's look writes, and the chord has no default binding's shape", () => {
  expect(STATE_SETTING.key).not.toBe("editor.minimap.enabled");
  expect(STATE_KEY.key).toBe("ctrl+alt+shift+j");
});
