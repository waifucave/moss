// Windows: the tray's "Open MOSS" starts the app's real executable (the record names the install FOLDER), and a record whose
// executable is gone is a log line, never a throw.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { homeWithRecord, launch } from "../launch-app-rows";

const root = mkdtempSync(join(tmpdir(), "moss-l13-win-launch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const standIn = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "whoami.exe");

describe.skipIf(process.platform !== "win32")("launchApp on Windows", () => {
  for (const [program, exe] of [["moss", "MOSS.exe"], ["code", "MOSS Code.exe"]] as const) {
    test(`${program}: a record naming the install folder starts ${exe}`, async () => {
      const folder = join(root, `install-${program}`);
      mkdirSync(folder, { recursive: true });
      copyFileSync(standIn, join(folder, exe));
      const r = await launch("win32", homeWithRecord(program, folder), program, true);
      console.log(`[parity] launchApp(${program}) started=${JSON.stringify(r.started)} pid=${r.child?.pid ?? "none"} log=${JSON.stringify(r.lines)}`);
      expect(r.started).toEqual([join(folder, exe)]);
      expect(typeof r.child?.pid).toBe("number");
    });
  }

  test("a record whose executable is missing logs a line, does not throw, and starts nothing", async () => {
    const folder = join(root, "install-empty");
    mkdirSync(folder, { recursive: true });
    const r = await launch("win32", homeWithRecord("moss", folder), "moss");
    console.log(`[parity] launchApp(missing exe) started=${JSON.stringify(r.started)} log=${JSON.stringify(r.lines)}`);
    expect(r.started).toEqual([]);
    expect(r.lines.length).toBe(1);
  });

  test("a start that fails after the call returned is logged, the engine keeps running", async () => {
    const folder = join(root, "install-broken");
    mkdirSync(folder, { recursive: true });
    // A file that is not an executable: the OS refuses to run it, asynchronously.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(folder, "MOSS.exe"), "not a program");
    const r = await launch("win32", homeWithRecord("moss", folder), "moss", true);
    await new Promise((res) => setTimeout(res, 500));
    console.log(`[parity] launchApp(broken exe) started=${JSON.stringify(r.started)} log=${JSON.stringify(r.lines)}`);
    expect(r.lines.some((l) => l.includes("did not open"))).toBe(true);
  });
});
