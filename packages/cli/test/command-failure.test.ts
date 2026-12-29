import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failureText, nobodyListens } from "../src/command-failure";
import { runCli } from "./helpers/run-cli";

const WITH_NO_ENGINE = [
  ["ping"], ["sessions"], ["send", "abc", "hi"], ["watch", "abc"], ["add-dir", "abc", "."], ["cd", "abc", "."], ["steer", "abc", "hi"],
  ["interrupt", "abc"], ["compact", "abc"], ["agents"], ["resume"], ["resume", "abc", "hi"], ["trust", "."], ["trust", "list"], ["skills"],
  ["mcp"], ["bg", "list", "abc"], ["routines"], ["-p", "hi"],
];

describe("a command with no engine running", () => {
  // Four at a time: each is a process of its own.
  test("says so in one sentence and fails", async () => {
    const got: Record<string, string> = {};
    const left = [...WITH_NO_ENGINE];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let args = left.shift(); args !== undefined; args = left.shift()) {
        const r = await runCli(args);
        got[args.join(" ")] = `${r.code} ${r.err.trim()}`;
      }
    }));
    const said = "1 MOSS isn't running on this environment: start it, then try again";
    expect(got).toEqual(Object.fromEntries(WITH_NO_ENGINE.map((a) => [a.join(" "), said])));
  }, 120_000);
});

test("an engine's refusal is its sentence, without the protocol's number", () => {
  expect(failureText(new Error("There's no model to answer with yet (code -32602)"))).toBe("There's no model to answer with yet");
  expect(failureText("said as text")).toBe("said as text");
});

test("a fault in the program keeps its stack", () => {
  expect(failureText(new TypeError("x is not a function"))).toContain("command-failure.test.ts");
});

test.skipIf(process.platform === "win32")("a socket whose engine crashed counts as none", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "moss-sock-")), "run");
  mkdirSync(dir);
  const path = join(dir, "core.sock");
  const err = await Bun.connect({ unix: path, socket: { data() {} } }).then(() => undefined, (e: unknown) => e);
  expect(nobodyListens(err)).toBe(true);
  expect(nobodyListens(new Error("bad token"))).toBe(false);
});
