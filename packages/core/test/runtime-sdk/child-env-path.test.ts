// A1 fix round: the rule `login-shell-path.ts` states — a spawn that needs the user's tools must pass
// an env derived from `process.env` AT SPAWN TIME, because under Bun a spawn without an `env` keeps
// the process's ORIGINAL environment after `process.env.PATH` changes. `buildChildEnv` is how the
// MOSS child (and through it its Bash tool and stdio MCP servers) gets PATH, so it must read
// `process.env.PATH` when it is CALLED, never a copy cached at module load.
import { afterEach, describe, expect, test } from "bun:test";
import { buildChildEnv, type MossOptionsInput } from "../../src/runtime-sdk/mode-options";
import { embeddedSessionOptions } from "../../src/runtime-sdk/turn-loop/embedded-session";

const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
});

describe("buildChildEnv — PATH is read from process.env at call time", () => {
  test("a PATH change after module load (the boot-time login-shell merge) reaches the next child", () => {
    const input = { home: "/tmp/moss-child-env-test-home", model: "codex-oauth/gpt-5.6-terra" } as unknown as MossOptionsInput;
    process.env.PATH = "/usr/bin:/bin";
    expect(buildChildEnv(input).PATH).toBe("/usr/bin:/bin");
    process.env.PATH = "/opt/homebrew/bin:/usr/bin:/bin";
    expect(buildChildEnv(input).PATH).toBe("/opt/homebrew/bin:/usr/bin:/bin");
  });
});

describe("the runtime is told where the sessions' temp folders are kept", () => {
  const tmp = process.env.MOSS_TMPDIR;
  afterEach(() => { if (tmp === undefined) delete process.env.MOSS_TMPDIR; else process.env.MOSS_TMPDIR = tmp; });
  const both = () => [
    buildChildEnv({ home: "/tmp/moss-child-env-test-home", model: "codex-oauth/gpt-5.6-terra" } as unknown as MossOptionsInput).MOSS_TMPDIR,
    embeddedSessionOptions({ home: "/tmp/moss-child-env-test-home", spawn: (() => { throw new Error("unused"); }) as never }, { model: "anthropic/claude-x", cwd: "/tmp" }).env?.MOSS_TMPDIR,
  ];

  test("as the engine has it (`runtimeSessionTemp` names the same folder); not at all where it isn't set", () => {
    process.env.MOSS_TMPDIR = "/tmp/elsewhere";
    expect(both()).toEqual(["/tmp/elsewhere", "/tmp/elsewhere"]);
    delete process.env.MOSS_TMPDIR;
    expect(both()).toEqual([undefined, undefined]);
  });
});
