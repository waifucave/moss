// Builds MOSS Connect, `helper/MOSS Connect.app` (the manifest's `helper.bin`), from `mac/*.swift`. macOS only; the release and the dev build run
// it (moss.build.json) and sign what it makes.
//
//   bun scripts/build-helper.ts
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const PLUGIN = resolve(import.meta.dir, "..");
export const NAME = "MOSS Connect";
export const APP = join(PLUGIN, "helper", `${NAME}.app`);

/** What macOS shows under its question, by the key it reads it from. Without one of these it refuses that app without asking. */
export const USAGE = {
  NSCalendarsFullAccessUsageDescription: "Your bots look up, add and change appointments in your calendars when you ask them to.",
  NSRemindersFullAccessUsageDescription: "Your bots look up, add and finish your reminders when you ask them to.",
  NSContactsUsageDescription: "Your bots look up the people you name in your contacts, and add new ones when you ask them to.",
  NSAppleEventsUsageDescription: "Your bots use this app for you when you ask them to.",
} as const;

export function infoPlist(identifier: string, version: string): string {
  const rows: Record<string, string | true> = {
    CFBundleIdentifier: identifier, CFBundleName: NAME, CFBundleDisplayName: NAME, CFBundleExecutable: NAME, CFBundlePackageType: "APPL", CFBundleIconFile: "icon",
    CFBundleInfoDictionaryVersion: "6.0", CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: "26.0", LSUIElement: true, ...USAGE,
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${
    Object.entries(rows).map(([k, v]) => `  <key>${k}</key>${v === true ? "<true/>" : `<string>${v}</string>`}`).join("\n")}\n</dict>\n</plist>\n`;
}

/** The nearest file of this name in the folders above. */
function above(rel: string): string | undefined {
  for (let at = PLUGIN; ; at = resolve(at, "..")) {
    if (existsSync(join(at, rel))) return join(at, rel);
    if (resolve(at, "..") === at) return undefined;
  }
}

if (import.meta.main) {
  if (process.platform !== "darwin") { console.error("build-helper: MOSS Connect is built on macOS"); process.exit(1); }
  const manifest = JSON.parse(readFileSync(join(PLUGIN, "moss.json"), "utf8")) as { helper: { identifier: Record<string, string> } };
  const versionFile = above("VERSION"), icon = above("apps/moss/build/icon.icns");
  rmSync(APP, { recursive: true, force: true });
  mkdirSync(join(APP, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(APP, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(APP, "Contents", "Info.plist"), infoPlist(manifest.helper.identifier["darwin-arm64"]!, versionFile === undefined ? "0.0.0" : readFileSync(versionFile, "utf8").trim()));
  if (icon !== undefined) copyFileSync(icon, join(APP, "Contents", "Resources", "icon.icns"));
  const sources = readdirSync(join(PLUGIN, "mac")).filter((f) => f.endsWith(".swift")).sort().map((f) => join(PLUGIN, "mac", f));
  const r = spawnSync("xcrun", ["swiftc", "-O", "-gnone", "-swift-version", "5", "-target", "arm64-apple-macosx26.0", "-o", join(APP, "Contents", "MacOS", NAME), ...sources], { stdio: "inherit" });
  if (r.status !== 0) { rmSync(APP, { recursive: true, force: true }); process.exit(1); }
}
