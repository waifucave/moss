// The person's own registry keys (src/platform/user-registry.ts), and connecting their browser with them (src/browser/own-browser.ts), on
// a scratch key each row makes and removes: no browser's own key is touched.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOST_NAME, OwnBrowser, fileOwnBrowserStore, storePage } from "../../src/browser/own-browser";
import { userRegistry } from "../../src/platform/user-registry";

const reg = (...args: string[]) => {
  const r = Bun.spawnSync([`${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\reg.exe`, ...args], { stdout: "pipe", stderr: "ignore" });
  return { code: r.exitCode, text: r.stdout.toString() };
};

test.skipIf(process.platform !== "win32")("Windows: a key is made with its text, found, read the same by reg.exe, and taken away with what is under it", () => {
  const r = userRegistry(), top = `Software\\MOSS-test-${process.pid}-${Date.now()}`, key = `${top}\\NativeMessagingHosts\\com.example.host`, text = "C:\\A folder\\host.json";
  try {
    expect([r.has(top), r.has(key)]).toEqual([false, false]);
    expect(r.set(key, text)).toBe(true);
    expect([r.has(top), r.has(key)]).toEqual([true, true]);
    const said = reg("query", `HKCU\\${key}`, "/ve");
    expect(said.code).toBe(0);
    expect(said.text).toContain(text);
    expect(said.text).toContain("REG_SZ");
    r.remove(key);
    expect([r.has(top), r.has(key)]).toEqual([true, false]);
    r.remove(key);
    r.set(key, text);
    r.remove(top);
    expect(reg("query", `HKCU\\${top}`).code).not.toBe(0);
  } finally {
    r.remove(top);
  }
});

test.skipIf(process.platform !== "win32")("Windows: connecting names MOSS's program in the key of each browser that is here, and taking it back removes it", async () => {
  const real = userRegistry(), top = `Software\\MOSS-test-${process.pid}-${Date.now()}`, at = (key: string) => `${top}\\${key}`;
  const home = mkdtempSync(join(tmpdir(), "moss-own-")), mossHome = join(home, ".moss"), opened: string[][] = [];
  const edge = "Software\\Microsoft\\Edge", brave = "Software\\BraveSoftware\\Brave-Browser", host = `NativeMessagingHosts\\${HOST_NAME}`;
  try {
    const own = new OwnBrowser({
      stage: "published", platform: "win32", home, mossHome, store: fileOwnBrowserStore(mossHome), open: (argv) => void opened.push(argv),
      program: async () => ({ bun: "C:\\MOSS\\bun.exe", script: "C:\\sky\\src\\browser\\native-host.mjs", socket: "C:\\data\\browser.sock" }),
      registry: { has: (k) => real.has(at(k)), set: (k, text) => real.set(at(k), text), remove: (k) => real.remove(at(k)) },
    });
    expect(await own.state()).toBeUndefined();
    for (const k of [edge, brave]) real.set(at(k), "");
    expect((await own.here()).map((b) => b.key)).toEqual(["edge", "brave"]);
    await own.connect("msedge.exe");
    const file = join(mossHome, "bin", `${HOST_NAME}.json`);
    for (const k of [edge, brave]) expect(reg("query", `HKCU\\${at(k)}\\${host}`, "/ve").text).toContain(file);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ name: HOST_NAME, path: own.launcher });
    expect(opened).toEqual([["cmd", "/d", "/c", "start", "", "msedge.exe", storePage({ key: "edge" })]]);
    await own.disconnect();
    expect([edge, brave].map((k) => [real.has(at(k)), real.has(at(`${k}\\${host}`))])).toEqual([[true, false], [true, false]]);
    expect([existsSync(file), existsSync(own.launcher)]).toEqual([false, false]);
  } finally {
    real.remove(top);
    rmSync(home, { recursive: true, force: true });
  }
});

test("anywhere else there is none, and nothing fails", () => {
  if (process.platform === "win32") return;
  const r = userRegistry();
  expect([r.has("Software"), r.set("Software\\MOSS-test", "x")]).toEqual([false, false]);
  r.remove("Software\\MOSS-test");
});
