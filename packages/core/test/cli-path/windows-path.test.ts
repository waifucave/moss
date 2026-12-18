// "Use moss in the terminal" on Windows: `<MOSS home>\bin` on the user's `Path`, as a pure function over the value as stored, and
// the registry behind a small seam. The seam's real store runs on a Windows runner only, on a scratch value of HKCU\Environment
// that the row makes and deletes (never `Path`).
import { describe, expect, test } from "bun:test";
import { addToPath, parseStoredPath, pathHas, powershellUserPath, removeFromPath, setUserPath, type StoredPath, type UserPathStore } from "../../src/cli-path/windows-path";

const DIR = "C:\\Users\\P\\.moss\\bin";

describe("the Path value", () => {
  test("added at the end once, other entries as stored (unexpanded)", () => {
    expect(addToPath("%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\tools", DIR)).toBe(`%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;C:\\tools;${DIR}`);
    expect(addToPath("", DIR)).toBe(DIR);
    expect(addToPath("C:\\a;", DIR)).toBe(`C:\\a;${DIR}`);
    expect(addToPath(`C:\\a;${DIR}`, DIR)).toBe(`C:\\a;${DIR}`);
  });

  test("the same folder in another case, with a trailing backslash or in quotes is already there", () => {
    for (const v of [`C:\\a;c:\\users\\p\\.MOSS\\BIN`, `C:\\a;${DIR}\\`, `"${DIR}";C:\\a`]) {
      expect(pathHas(v, DIR)).toBe(true);
      expect(addToPath(v, DIR)).toBe(v);
    }
  });

  test("removed: every entry naming it, and nothing else; the ; edges", () => {
    expect(removeFromPath(`C:\\a;${DIR};C:\\b`, DIR)).toBe("C:\\a;C:\\b");
    expect(removeFromPath(`${DIR};C:\\a`, DIR)).toBe("C:\\a");
    expect(removeFromPath(`C:\\a;${DIR}`, DIR)).toBe("C:\\a");
    expect(removeFromPath(DIR, DIR)).toBe("");
    expect(removeFromPath(`C:\\a;;${DIR.toUpperCase()}\\;C:\\b;${DIR}`, DIR)).toBe("C:\\a;;C:\\b");
    expect(removeFromPath("C:\\a;;C:\\b;", DIR)).toBe("C:\\a;;C:\\b;");
    // A folder that only starts the same is another folder.
    expect(removeFromPath(`${DIR}2;C:\\a`, DIR)).toBe(`${DIR}2;C:\\a`);
  });

  test("add then remove gives the value back", () => {
    for (const v of ["", "C:\\a", "%SystemRoot%\\x;C:\\Jos\u00e9\\bin", "C:\\a;;C:\\b"]) expect(removeFromPath(addToPath(v, DIR), DIR)).toBe(v);
  });
});

/** A registry in memory, counting the writes and the broadcasts. */
function fakeStore(initial: StoredPath | null): UserPathStore & { now: StoredPath | null; writes: number; broadcasts: number } {
  const s = {
    now: initial, writes: 0, broadcasts: 0,
    async read() { return s.now; },
    async write(v: StoredPath) { s.writes++; s.now = v.value === "" ? null : v; },
    async broadcast() { s.broadcasts++; return true; },
  };
  return s;
}

describe("through the seam", () => {
  test("on keeps the value's kind, writes once and broadcasts; a second on writes nothing", async () => {
    const reg = fakeStore({ value: "%USERPROFILE%\\bin", kind: "REG_EXPAND_SZ" });
    expect(await setUserPath(reg, DIR, true)).toBe(true);
    expect(reg.now).toEqual({ value: `%USERPROFILE%\\bin;${DIR}`, kind: "REG_EXPAND_SZ" });
    expect(await setUserPath(reg, DIR, true)).toBe(true);
    expect([reg.writes, reg.broadcasts]).toEqual([1, 1]);
    expect(await setUserPath(reg, DIR, false)).toBe(false);
    expect(reg.now).toEqual({ value: "%USERPROFILE%\\bin", kind: "REG_EXPAND_SZ" });
    expect([reg.writes, reg.broadcasts]).toEqual([2, 2]);
  });

  test("a REG_SZ value stays REG_SZ; a user with no Path gets one, and loses it again", async () => {
    const sz = fakeStore({ value: "C:\\a", kind: "REG_SZ" });
    await setUserPath(sz, DIR, true);
    expect(sz.now?.kind).toBe("REG_SZ");
    const none = fakeStore(null);
    await setUserPath(none, DIR, true);
    expect(none.now).toEqual({ value: DIR, kind: "REG_EXPAND_SZ" });
    await setUserPath(none, DIR, false);
    expect(none.now).toBeNull();
  });

  test("the read script's answer", () => {
    expect(parseStoredPath("NONE\r\n")).toBeNull();
    expect(parseStoredPath(`ExpandString ${Buffer.from("C:\\Jos\u00e9;%X%").toString("base64")}\r\n`)).toEqual({ kind: "REG_EXPAND_SZ", value: "C:\\Jos\u00e9;%X%" });
    expect(parseStoredPath("String \r\n")).toEqual({ kind: "REG_SZ", value: "" });
    expect(parseStoredPath("garbage")).toBeUndefined();
  });

  test("the store takes only a plain value name", () => {
    expect(() => powershellUserPath({ systemRoot: "C:\\Windows", name: "Path'; x" })).toThrow();
  });

  test.skipIf(process.platform !== "win32")("Windows: a scratch value of HKCU\\Environment, written as REG_EXPAND_SZ through PowerShell, read back exactly, then removed", async () => {
    const name = `MOSS_TEST_PATH_${process.pid}_${Date.now()}`;
    const store = powershellUserPath({ systemRoot: process.env.SystemRoot ?? "C:\\Windows", name });
    try {
      expect(await store.read()).toBeNull();
      await store.write({ value: "%USERPROFILE%\\x;C:\\Jos\u00e9", kind: "REG_EXPAND_SZ" });
      expect(await setUserPath(store, DIR, true)).toBe(true);
      expect(await store.read()).toEqual({ value: `%USERPROFILE%\\x;C:\\Jos\u00e9;${DIR}`, kind: "REG_EXPAND_SZ" });
      expect(await setUserPath(store, DIR, false)).toBe(false);
      expect(await store.read()).toEqual({ value: "%USERPROFILE%\\x;C:\\Jos\u00e9", kind: "REG_EXPAND_SZ" });
      // The broadcast's script runs (Add-Type and SendMessageTimeout) and says so.
      expect(await store.broadcast()).toBe(true);
    } finally {
      await store.write({ value: "", kind: "REG_EXPAND_SZ" });
    }
    expect(await store.read()).toBeNull();
  }, 120_000);
});
