import { expect, test } from "bun:test";
import { textButtonsReady } from "./text-size-step";

test("the text-size row waits for the arrow to open and close, even when all buttons are ready", () => {
  const ready = ["Allow: yes", "Deny: yes", "Another choice: yes"];
  expect(textButtonsReady(ready, true, "false")).toBe(false);
  expect(textButtonsReady(ready, true, "true")).toBe(true);
  expect(textButtonsReady(ready, false, "true")).toBe(false);
  expect(textButtonsReady(ready, false, undefined)).toBe(false);
  expect(textButtonsReady(ready.slice(0, 2), false, "false")).toBe(true);
  expect(textButtonsReady(ready.slice(0, 2), true, "true")).toBe(false);
  expect(textButtonsReady([...ready, "Another: no"], true, "true")).toBe(false);
});
