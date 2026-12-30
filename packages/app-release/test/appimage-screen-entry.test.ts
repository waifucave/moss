// An AppImage has no package script, so the app's copy-out of the engine writes the screen helper's desktop entry (the Wayland portal
// names MOSS Screen from `com.waifucave.moss.screen.desktop`; the deb and the rpm install the same entry from packaging/linux).
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOutOfAppImage, engineResetCommand, locateDaemonBinary, screenDesktopEntry } from "../src/engine-launch";

const root = mkdtempSync(join(tmpdir(), "moss-appimage-entry-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function mount(name: string, files: string[]): string {
  const dir = join(root, name, "resources", "daemon");
  mkdirSync(dir, { recursive: true });
  for (const f of files) writeFileSync(join(dir, f), `${f} v1\n`);
  return join(dir, "moss-core");
}

describe.skipIf(process.platform === "win32")("the AppImage's copy-out and the screen helper's desktop entry", () => {
  test("the reset card names an engine that remains after the AppImage quits", () => {
    const core = mount("reset", ["moss-core", "moss-link", "moss-plugin-bun"]);
    const data = join(root, "reset-data");
    const env = { APPIMAGE: join(root, "MOSS.AppImage"), XDG_DATA_HOME: data };
    expect(engineResetCommand(core, {}, "linux")).toBe(`"${core}" engine reset`);
    expect(engineResetCommand(core, { ...env, XDG_DATA_HOME: core }, "linux")).toBeUndefined();
    const command = engineResetCommand(core, env, "linux");
    rmSync(join(root, "reset"), { recursive: true });
    const copy = join(data, "moss/bin/moss-core");
    expect(command).toBe(`"${copy}" engine reset`);
    expect(readFileSync(copy, "utf8").trim()).toBe("moss-core v1");
  });

  test("engine prepare runs beside the mounted plugins and local model, even on a clean home", () => {
    const binary = mount("placement", ["moss-core", "moss-link", "moss-plugin-bun"]);
    const resourcesPath = join(root, "placement", "resources");
    const userHome = join(root, "first");
    expect(locateDaemonBinary({ env: { APPIMAGE: join(root, "Example.AppImage") }, packaged: true, platform: "linux", userHome, resourcesPath, placement: true })).toBe(binary);
  });

  test("the entry is hidden, named MOSS Screen, and runs the copied helper", () => {
    expect(screenDesktopEntry("/home/p/.local/share/moss/bin/moss-screen")).toBe("[Desktop Entry]\nType=Application\nName=MOSS Screen\nExec=/home/p/.local/share/moss/bin/moss-screen\nNoDisplay=true\n");
    expect(screenDesktopEntry("/home/a b/moss-screen")).toContain('Exec="/home/a b/moss-screen"\n');
    expect(screenDesktopEntry("/home/a %f/100%/moss-screen")).toContain('Exec="/home/a %%f/100%%/moss-screen"\n');
  });

  test("refresh the desktop database only after publishing a changed entry", () => {
    const core = mount("refresh", ["moss-core", "moss-screen"]);
    const home = join(root, "refresh-home");
    const calls: string[] = [];
    const refresh = (dir: string) => {
      if (existsSync(join(dir, "com.waifucave.moss.screen.desktop"))) calls.push(dir);
    };
    for (let i = 0; i < 2; i++) copyOutOfAppImage(core, { XDG_DATA_HOME: home }, home, refresh);
    expect(calls).toEqual([join(home, "applications")]);
  });

  test("with the helper in the AppImage the copy-out writes ~/.local/share/applications/com.waifucave.moss.screen.desktop, 0644, and again unchanged", () => {
    const core = mount("with", ["moss-core", "moss-link", "moss-plugin-bun", "moss-screen"]);
    const userHome = join(root, "u1");
    const env = { XDG_DATA_HOME: join(userHome, "data") };
    const target = copyOutOfAppImage(core, env, userHome);
    const entry = join(userHome, "data", "applications", "com.waifucave.moss.screen.desktop");
    expect(readFileSync(entry, "utf8")).toBe(screenDesktopEntry(join(userHome, "data", "moss", "bin", "moss-screen")));
    expect(statSync(entry).mode & 0o777).toBe(0o644);
    console.log(`[appimage] desktop entry ${entry}: ${readFileSync(entry, "utf8").split("\n").filter((l) => l.startsWith("Exec=") || l.startsWith("NoDisplay=")).join(", ")}`);
    expect(readdirSync(join(userHome, "data", "applications"))).toEqual(["com.waifucave.moss.screen.desktop"]);
    copyOutOfAppImage(core, env, userHome);
    expect(readdirSync(join(userHome, "data", "applications"))).toEqual(["com.waifucave.moss.screen.desktop"]);
    expect(existsSync(target)).toBe(true);
  });

  test("without the helper (arm64) no entry is written; the dev profile writes none either", () => {
    const without = mount("without", ["moss-core", "moss-link", "moss-plugin-bun"]);
    const home1 = join(root, "u2");
    copyOutOfAppImage(without, { XDG_DATA_HOME: join(home1, "data") }, home1);
    expect(existsSync(join(home1, "data", "applications"))).toBe(false);
    const withIt = mount("dev", ["moss-core", "moss-link", "moss-plugin-bun", "moss-screen"]);
    const home2 = join(root, "u3");
    copyOutOfAppImage(withIt, { XDG_DATA_HOME: join(home2, "data"), MOSS_PROFILE: "dev" }, home2);
    expect(existsSync(join(home2, "data", "applications"))).toBe(false);
  });

  test("an entry that cannot be written never fails the copy-out", () => {
    const core = mount("blocked", ["moss-core", "moss-screen"]);
    const userHome = join(root, "u4");
    mkdirSync(join(userHome, "data"), { recursive: true });
    writeFileSync(join(userHome, "data", "applications"), "a file where the folder should be\n");
    expect(() => copyOutOfAppImage(core, { XDG_DATA_HOME: join(userHome, "data") }, userHome)).not.toThrow();
  });
});
