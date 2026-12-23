import { expect, test } from "bun:test";
import { newSessionPress } from "../src/main/shortcuts";
import { SystemKey, systemKey } from "../src/main/system-key";

test("the key for a new session is the person's letter with the three modifiers of their system, or none", () => {
  expect([systemKey(undefined, "darwin"), systemKey("J", "win32"), systemKey("off", "linux")]).toEqual(["Command+Option+Shift+N", "Control+Alt+Shift+J", undefined]);
});

test("a changed key takes the new one and gives the old one back; one held by another program is not given back", () => {
  const seen: string[] = [];
  const key = new SystemKey({ register: (k) => { seen.push(`+${k}`); return k !== "taken"; }, unregister: (k) => seen.push(`-${k}`), press: () => undefined });
  key.set("a"); key.set("a"); key.set("b"); key.set("taken"); key.set(undefined); key.set("c"); key.close();
  expect(seen).toEqual(["+a", "-a", "+b", "-b", "+taken", "+c", "-c"]);
});

test("in the window, Cmd+N (Ctrl+N elsewhere) begins a new session", () => {
  const press = (o: object) => ({ type: "keyDown", key: "n", control: false, meta: false, alt: false, shift: false, ...o });
  expect([newSessionPress(press({ meta: true }), "darwin"), newSessionPress(press({ control: true }), "darwin"), newSessionPress(press({ control: true }), "linux"), newSessionPress(press({ meta: true, shift: true }), "darwin"), newSessionPress(press({}), "darwin")]).toEqual([true, false, true, false, false]);
});
