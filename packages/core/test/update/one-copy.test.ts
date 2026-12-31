// What both apps carry is kept once (update/one-copy.ts). Temp folders and stand-in files only.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appFolderOf, oneCopy, runOneCopy } from "../../src/update/one-copy";

const root = mkdtempSync(join(tmpdir(), "moss-one-copy-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const put = (folder: string, rel: string, text: string, size = 20_000): void => {
  mkdirSync(dirname(join(folder, rel)), { recursive: true });
  writeFileSync(join(folder, rel), text.padEnd(size, "."));
};

describe("one copy of what both apps carry", () => {
  test("the same large files become second names; anything else stays; replacing one leaves the other's", async () => {
    const mine = join(root, "moss"), other = join(root, "code");
    for (const rel of ["resources/plugins/a b/same", "resources/differs", "small", "running.exe"]) {
      put(mine, rel, rel === "resources/differs" ? "mine" : rel, rel === "small" ? 100 : undefined);
      put(other, rel, rel === "resources/differs" ? "theirs" : rel, rel === "small" ? 100 : undefined);
    }
    put(mine, "resources/host/resources.pak", "pak");
    put(other, "resources.pak", "pak");
    const done = await oneCopy(mine, other, { skip: [join(mine, "running.exe")] });
    expect(done).toEqual({ linked: 2, bytes: 40_000, kept: 0 });
    const one = (rel: string, theirs = rel) => statSync(join(mine, rel)).ino === statSync(join(other, theirs)).ino;
    expect([one("resources/plugins/a b/same"), one("resources/host/resources.pak", "resources.pak")]).toEqual([true, true]);
    expect([one("resources/differs"), one("small"), one("running.exe")]).toEqual([false, false, false]);
    expect(readFileSync(join(mine, "resources/differs"), "utf8").startsWith("mine")).toBe(true);
    // Asked again, nothing is left to do.
    expect((await oneCopy(mine, other, { skip: [join(mine, "running.exe")] })).linked).toBe(0);
    // An update replaces a file by name: the other app keeps what it had.
    writeFileSync(join(root, "new"), "newer");
    renameSync(join(root, "new"), join(other, "resources/plugins/a b/same"));
    expect(readFileSync(join(mine, "resources/plugins/a b/same"), "utf8").startsWith("resources/plugins")).toBe(true);
    expect(readdirSync(join(mine, "resources"), { recursive: true }).some((f) => String(f).endsWith(".moss-one"))).toBe(false);
    expect(existsSync(join(mine, "resources", "plugins"))).toBe(true);
  });

  test("the command takes the other app's own engine, and nothing that isn't one", async () => {
    const said: string[] = [], errors: string[] = [];
    const env = (execPath: string) => ({ execPath, out: (l: string) => void said.push(l), err: (l: string) => void errors.push(l) });
    const engine = (app: string) => join(root, app, "resources", "daemon", "moss-core.exe");
    for (const app of ["a", "b"]) { put(join(root, app), "resources/plugins/x", "x"); put(join(root, app), "resources/daemon/moss-core.exe", "engine"); }
    expect(appFolderOf(engine("a"))).toBe(join(root, "a"));
    expect(await runOneCopy(["--other", join(root, "b")], env(engine("a")))).toBe(2);
    expect(await runOneCopy(["--other", engine("a")], env(engine("a")))).toBe(2);
    expect(await runOneCopy(["--other", engine("b")], env(engine("a")))).toBe(0);
    // The running program itself stays a copy.
    expect(JSON.parse(said.at(-1)!)).toEqual({ linked: 1, bytes: 20_000, kept: 0, ms: expect.any(Number) });
    expect(errors.length).toBe(2);
  });
});
