import { expect, test } from "bun:test";
import { printsColour } from "../src/main";
import { runCli } from "./helpers/run-cli";

test("lines carry colour codes in a terminal that has them, never in a pipe, and never with NO_COLOR", () => {
  const at = (terminal: boolean, env: Record<string, string> = {}, turn = false) => printsColour({ terminal, env, turn });
  expect([at(true), at(true, { NO_COLOR: "" }), at(true, { NO_COLOR: "1" }), at(true, { TERM: "dumb" }), at(false)]).toEqual([true, true, false, false, false]);
});

test("a turn's lines in a pipe keep the codes the programs that read them know", () => {
  expect(printsColour({ terminal: false, turn: true, env: {} })).toBe(true);
  expect(printsColour({ terminal: true, turn: true, env: { NO_COLOR: "1" } })).toBe(false);
});

test("moss doctor writes no escape sequence into a pipe", async () => {
  const r = await runCli(["doctor"]);
  expect(r.out).toContain("runtimes");
  expect(r.out + r.err).not.toContain("\u001b");
}, 60_000);
