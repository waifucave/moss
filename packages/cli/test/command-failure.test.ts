import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CORE_VERSION } from "@waifucave/moss-core";
import { failureText, heardHello, nobodyListens } from "../src/command-failure";
import { runAuth, runModel } from "../src/settings-cli";
import { runSettings } from "../src/settings-list-cli";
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

/** A program that listens on `path` until it is ended. */
const LISTENS = (path: string): string => `Bun.listen({ unix: ${JSON.stringify(path)}, socket: { data() {} } }); console.log("listening"); setInterval(() => {}, 1000);`;

const connecting = (path: string): Promise<unknown> => Bun.connect({ unix: path, socket: { data() {} } }).then((s) => { s.end(); return undefined; }, (e: unknown) => e);

test("a socket whose engine crashed counts as none, and so does one that never was", async () => {
  // Ended without a word, as a crash is: its socket file stays. A Windows pipe goes with its program.
  const windows = process.platform === "win32";
  const at = (name: string) => (windows ? `\\\\.\\pipe\\moss-test-${process.pid}-${name}` : join(mkdtempSync(join("/tmp", "moss-sock-")), name));
  const path = at("core.sock");
  const engine = Bun.spawn([process.execPath, "-e", LISTENS(path)], { stdout: "pipe", stderr: "ignore" });
  try {
    await engine.stdout.getReader().read();
    expect(await connecting(path)).toBeUndefined();
    engine.kill("SIGKILL");
    await engine.exited;
    const crashed = await connecting(path);
    if (!windows) {
      expect(existsSync(path)).toBe(true);
      expect((crashed as { code?: string }).code).toBe("ECONNREFUSED");
    }
    expect(nobodyListens(crashed)).toBe(true);
    expect(nobodyListens(await connecting(at("never.sock")))).toBe(true);
    expect(nobodyListens(new Error("bad token"))).toBe(false);
  } finally {
    engine.kill("SIGKILL");
    if (!windows) rmSync(dirname(path), { recursive: true, force: true });
  }
});

test("an answer in another shape names both versions, and nothing of what was answered", async () => {
  const says = "This command can't read MOSS's answer: MOSS is another version (0.9.0) than this command (";
  heardHello({ ok: true, serverVersion: "0.9.0" });
  const call = async () => ({ models: "sample-answer", computers: [{ sample: "sample-answer" }] });
  const io = { ask: async () => false, readKey: async () => "" };
  for (const failed of [runModel([], call), runSettings([], call, io), runAuth(["credentials", "list", "anthropic"], call, async () => "")]) {
    const said = failureText(await failed.then(() => "", (e: unknown) => e));
    expect(said).toStartWith(says + CORE_VERSION);
    expect(said).not.toContain("sample-answer");
  }
  heardHello({ ok: true, serverVersion: CORE_VERSION });
  expect(failureText(await runModel([], call).catch((e: unknown) => e))).toBe(`This command can't read MOSS's answer, though both are version ${CORE_VERSION}`);
});
