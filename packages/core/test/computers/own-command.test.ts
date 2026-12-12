// `ownEngineCommand`: the home copy's path, only while the running engine is that copy.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownEngineCommand } from "../../src/computers/own-command";
import { engineBinaryPath } from "../../src/update/engine-copy";

const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-own-command-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("ownEngineCommand", () => {
  test("the home copy when the running engine is it; absent for anything else", () => {
    const copy = engineBinaryPath(home);
    mkdirSync(join(copy, ".."), { recursive: true });
    writeFileSync(copy, "x");
    const elsewhere = join(home, "other-moss-core");
    writeFileSync(elsewhere, "x");
    expect(ownEngineCommand(home, copy)).toBe(copy);
    // The same file reached through a link is still the copy.
    const link = join(home, "link-to-copy");
    symlinkSync(copy, link);
    expect(ownEngineCommand(home, link)).toBe(copy);
    // From source (a plain Bun), an engine started from anywhere else, no home, no copy installed.
    expect(ownEngineCommand(home, "/usr/local/bin/bun")).toBeUndefined();
    expect(ownEngineCommand(home, elsewhere)).toBeUndefined();
    expect(ownEngineCommand(undefined, copy)).toBeUndefined();
    expect(ownEngineCommand(join(home, "empty"), copy)).toBeUndefined();
  });
});
