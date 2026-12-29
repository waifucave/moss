import { expect, test } from "bun:test";
import { DEVICE_USAGE, DEVICE_VERBS } from "../src/device-cli";
import { runCli } from "./helpers/run-cli";

// The words `moss device` takes are the ones its usage names: `leave` and `add-back` were in the help and the document and
// answered with the usage.
test("every verb the usage names is one moss device takes", () => {
  const named = DEVICE_USAGE.replace("usage: moss device ", "").split(" | ").map((part) => part.split(" ")[0]!);
  expect([...new Set(named)].sort()).toEqual([...DEVICE_VERBS].sort());
});

test.each([[["leave"]], [["add-back", "Studio"]]])("moss device %p reaches the engine", async (args) => {
  const r = await runCli(["device", ...args]);
  expect(r.err).toContain("MOSS isn't running on this environment");
  expect(r.err).not.toContain("usage:");
  expect(r.code).toBe(1);
}, 30_000);

test("a word moss device doesn't know is refused with the usage", async () => {
  const r = await runCli(["device", "leaves"]);
  expect(r.err).toContain("usage: moss device");
  expect(r.code).toBe(2);
}, 30_000);
