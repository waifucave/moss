// Linux: the tray's "Open MOSS" starts the app's real executable (a package record names /opt/<app>; an AppImage record is the
// .AppImage file itself), and a missing one is a log line, never a throw.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "bun:test";
import { homeWithRecord, launch } from "../launch-app-rows";

const root = mkdtempSync(join(tmpdir(), "moss-l13-linux-launch-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform === "win32")("launchApp on Linux", () => {
  for (const [program, exe] of [["moss", "moss-app"], ["code", "moss-code"]] as const) {
    test(`${program}: a package record naming the install folder starts ${exe}`, async () => {
      const folder = join(root, `opt-${program}`);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, exe), "stand-in");
      const r = await launch("linux", homeWithRecord(program, folder), program);
      console.log(`[parity] launchApp(${program}, deb) started=${JSON.stringify(r.started)} log=${JSON.stringify(r.lines)}`);
      expect(r.started).toEqual([join(folder, exe)]);
    });
  }

  test("an AppImage record is the file that is started", async () => {
    mkdirSync(root, { recursive: true });
    const image = join(root, "MOSS-1.0.0.AppImage");
    writeFileSync(image, "stand-in");
    const r = await launch("linux", homeWithRecord("moss", image), "moss");
    console.log(`[parity] launchApp(AppImage) started=${JSON.stringify(r.started)}`);
    expect(r.started).toEqual([image]);
  });

  test("a record whose executable is missing logs a line and starts nothing", async () => {
    const folder = join(root, "opt-empty");
    mkdirSync(folder, { recursive: true });
    const r = await launch("linux", homeWithRecord("moss", folder), "moss");
    console.log(`[parity] launchApp(missing exe) started=${JSON.stringify(r.started)} log=${JSON.stringify(r.lines)}`);
    expect(r.started).toEqual([]);
    expect(r.lines.length).toBe(1);
  });
});
