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
