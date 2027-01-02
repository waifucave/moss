// The settings file on a paired phone: read whole but for the keys in it, saved as the person changed it, and never written over a newer one or as a
// text MOSS couldn't read.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS_FILE_HIDDEN as HIDDEN, SETTINGS_LIST_METHODS as M } from "@waifucave/moss-protocol";
import { settingsListMethods } from "../../src/settings-list/rpc";
import type { MethodContext } from "../../src/rpc/handler";

const phone = { caller: { kind: "user", client: "ios", device: "p".repeat(32) } } as MethodContext;
const start = (settings: Record<string, unknown> = {}) => {
  const path = join(mkdtempSync(join(tmpdir(), "settings-file-")), "settings.json");
  writeFileSync(path, JSON.stringify({ schemaVersion: 3, ...settings }));
  const methods = settingsListMethods(() => undefined, { path, self: () => "Studio" });
  return {
    path,
    disk: () => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>,
    read: (computer = "Studio", ctx = phone) => Promise.resolve(methods[M.settingsFile.name]!({ computer }, ctx)) as Promise<{ text: string; size: number; modified: number; hidden: number }>,
    save: (text: string, was?: { size: number; modified: number }) => Promise.resolve(methods[M.settingsSaveFile.name]!({ computer: "Studio", text, ...(was === undefined ? {} : { was: { size: was.size, modified: was.modified } }) }, phone)) as Promise<Record<string, unknown>>,
  };
};

describe("the settings file on a phone", () => {
  test("it is read with its size and time, changed and saved, and what the person took out is out", async () => {
    const f = start({ hooks: { enabled: false }, cleaner: { enabled: false } });
    const got = await f.read();
    expect(JSON.parse(got.text)).toEqual({ schemaVersion: 3, hooks: { enabled: false }, cleaner: { enabled: false } });
    expect([got.hidden, got.size]).toEqual([0, statSync(f.path).size]);
    expect(await f.save(JSON.stringify({ schemaVersion: 3, hooks: { enabled: true } }), got)).toMatchObject({ saved: true, size: statSync(f.path).size });
    expect(f.disk()).toEqual({ schemaVersion: 3, hooks: { enabled: true } });
  });

  test("a key in it stays here: it is not in the text, and saved with its sign left it keeps its value", async () => {
    const servers = {
      notes: { type: "stdio", command: "notes", args: ["--api-key", "arg-one", "--token=arg-two", "--plain"], env: { NOTES: "env-one" } },
      web: { type: "http", url: "https://me:pass-one@web.test/mcp" },
    };
    const f = start({ mcpServers: servers });
    const got = await f.read();
    for (const key of ["arg-one", "arg-two", "env-one", "pass-one"]) expect(got.text).not.toContain(key);
    expect(got.hidden).toBe(4);
    expect(got.text).toContain("--plain");
    const next = JSON.parse(got.text) as { mcpServers: { notes: { command: string; env: Record<string, string> } } };
    next.mcpServers.notes.command = "notes-two";
    next.mcpServers.notes.env.OTHER = "typed";
    expect(await f.save(JSON.stringify(next), got)).toMatchObject({ saved: true });
    expect(f.disk().mcpServers).toEqual({ ...servers, notes: { ...servers.notes, command: "notes-two", env: { NOTES: "env-one", OTHER: "typed" } } });
  });

  test("the sign of a hidden key at a place that has none is said, and nothing is written", async () => {
    const f = start({ mcpServers: { notes: { type: "stdio", command: "notes", env: { ONE: "kept" } } } });
    const before = f.disk();
    const moved = JSON.stringify({ schemaVersion: 3, mcpServers: { notes: { type: "stdio", command: "notes", env: { TWO: HIDDEN } } } });
    expect(await f.save(moved)).toEqual({ saved: false, why: "invalid", say: "mcpServers.notes.env.TWO" });
    expect(f.disk()).toEqual(before);
  });

  describe("a key among a command's words, whose places move as words come and go", () => {
    const notes = (args: readonly unknown[]) => ({ notes: { type: "stdio", command: "notes", args } });
    const saved = async (stored: string[], typed: string[]) => {
      const f = start({ mcpServers: notes(stored) });
      const got = await f.read();
      const answer = await f.save(JSON.stringify({ schemaVersion: 3, mcpServers: notes(typed) }), got);
      return { answer, args: (f.disk().mcpServers as { notes: { args: string[] } }).notes.args };
    };
    test("a word before it is deleted", async () => {
      expect(await saved(["--verbose", "--api-key", "key-one"], ["--api-key", HIDDEN])).toMatchObject({ answer: { saved: true }, args: ["--api-key", "key-one"] });
    });
    test("a word is added before it", async () => {
      expect(await saved(["--api-key", "key-one"], ["--verbose", "--api-key", HIDDEN])).toMatchObject({ answer: { saved: true }, args: ["--verbose", "--api-key", "key-one"] });
    });
    test("a new one is typed over it, alone and beside another that stays", async () => {
      expect(await saved(["--verbose", "--api-key", "key-one"], ["--verbose", "--api-key", "key-new"])).toMatchObject({ answer: { saved: true }, args: ["--verbose", "--api-key", "key-new"] });
      expect(await saved(["--api-key", "key-one", "--token", "key-two"], ["--api-key", "key-new", "--token", HIDDEN])).toMatchObject({ answer: { saved: true }, args: ["--api-key", "key-new", "--token", "key-two"] });
    });
    test("of two the first is deleted: it is said where, and nothing is written", async () => {
      const two = ["--api-key", "key-one", "--token", "key-two"];
      expect(await saved(two, ["--token", HIDDEN])).toEqual({ answer: { saved: false, why: "invalid", say: "mcpServers.notes.args.1" }, args: two });
    });
    test("two that changed places are not given to each other", async () => {
      const two = ["--api-key", "key-one", "--token", "key-two"];
      expect(await saved(two, ["--token", HIDDEN, "--api-key", HIDDEN])).toMatchObject({ answer: { saved: false, why: "invalid" }, args: two });
    });
    test("both stay as a word is added before them", async () => {
      expect(await saved(["--api-key", "key-one", "--token", "key-two"], ["--verbose", "--api-key", HIDDEN, "--token", HIDDEN])).toMatchObject({ answer: { saved: true }, args: ["--verbose", "--api-key", "key-one", "--token", "key-two"] });
    });
  });

  test("entries of a list keep their own key wherever they stand; one that moved and changed is said", async () => {
    const one = { name: "one", token: "key-one" }, two = { name: "two", token: "key-two" }, sign = (of: { name: string }) => ({ ...of, token: HIDDEN });
    const save = async (list: unknown[]) => {
      const f = start({ ofAPlugin: [one, two] });
      return [await f.save(JSON.stringify({ schemaVersion: 3, ofAPlugin: list })), f.disk().ofAPlugin];
    };
    expect(await save([sign(two), sign(one)])).toMatchObject([{ saved: true }, [two, one]]);
    expect(await save([sign(two)])).toMatchObject([{ saved: true }, [two]]);
    expect(await save([sign({ ...one, name: "renamed" }), sign(two)])).toMatchObject([{ saved: true }, [{ ...one, name: "renamed" }, two]]);
    expect(await save([sign({ ...two, name: "renamed" }), sign(one)])).toMatchObject([{ saved: false, why: "invalid", say: "ofAPlugin.0" }, [one, two]]);
  });

  test("one that changed since is not written over, unless the person chose it", async () => {
    const f = start();
    const got = await f.read();
    writeFileSync(f.path, JSON.stringify({ schemaVersion: 3, cleaner: { enabled: false } }));
    utimesSync(f.path, new Date(), new Date(got.modified + 5_000));
    const mine = JSON.stringify({ schemaVersion: 3, hooks: { enabled: false } });
    expect(await f.save(mine, got)).toEqual({ saved: false, why: "changed" });
    expect(f.disk()).toEqual({ schemaVersion: 3, cleaner: { enabled: false } });
    expect(await f.save(mine)).toMatchObject({ saved: true });
    expect(f.disk()).toEqual({ schemaVersion: 3, hooks: { enabled: false } });
  });

  test("a text MOSS can't read as its settings is not written, and it says where", async () => {
    const f = start();
    const before = f.disk();
    expect(await f.save("{")).toEqual({ saved: false, why: "invalid" });
    expect(await f.save("[]")).toEqual({ saved: false, why: "invalid" });
    expect(await f.save(JSON.stringify({ schemaVersion: 3, hooks: { enabled: "no" } }))).toEqual({ saved: false, why: "invalid", say: "hooks.enabled" });
    expect(f.disk()).toEqual(before);
  });

  test("an environment of another name is not this one, and a session is refused", async () => {
    const f = start();
    await expect(f.read("Laptop")).rejects.toThrow("Laptop");
    await expect(f.read("Studio", { caller: { kind: "session", sessionId: "s_one", sessionKind: "coding" } } as MethodContext)).rejects.toThrow();
  });
});
