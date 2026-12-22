// One registry value read in place (`platform/win-registry.ts`): the text it takes, and on Windows the real registry.
import { expect, test } from "bun:test";
import { registryText, registryValue } from "../src/platform/win-registry";

const wide = (s: string) => Buffer.from(s, "utf16le");

test("one closed string is its text; anything else is none", () => {
  const b = wide("C:\\Program Files\\Git\0");
  expect(registryText(b, b.length)).toBe("C:\\Program Files\\Git");
  expect(registryText(wide("\0"), 2)).toBe("");
  expect(registryText(wide("open"), 8)).toBeNull();
  expect(registryText(wide("a\0b\0"), 8)).toBeNull();
  expect(registryText(b, b.length + 2)).toBeNull();
  expect(registryText(b, 3)).toBeNull();
});

test.if(process.platform === "win32")("Windows' own values: a text as it is stored, an absent one, and one of another type", () => {
  const key = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  expect(registryValue("HKLM", key, "SystemRoot", "64")?.toLowerCase()).toBe((process.env.SystemRoot ?? "").toLowerCase());
  expect(registryValue("HKLM", key, "MOSS no such value", "64")).toBeNull();
  expect(registryValue("HKLM", "SOFTWARE\\MOSS no such key", "x", "64")).toBeNull();
  expect(registryValue("HKLM", key, "InstallDate", "64")).toBeUndefined();
  expect(registryValue("HKCU", "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "Personal")).toContain("%USERPROFILE%");
});

test.if(process.platform !== "win32")("another OS has no registry: the caller asks its own way", () => {
  expect(registryValue("HKLM", "SOFTWARE", "x")).toBeUndefined();
});
