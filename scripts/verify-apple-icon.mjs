// The compiled catalogue and the old-system fallback must both have reached
// the application before electron-builder signs it. A Dock override alone
// cannot supply an icon to Finder.
import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";

export function verifyAppleIcon(appPath) {
  const bundle = join(appPath, "Contents");
  const read = key => execFileSync("plutil", ["-extract", key, "raw", "-o", "-", join(bundle, "Info.plist")], { encoding: "utf8" }).trim();
  if (read("CFBundleIconName") !== "Icon" || read("CFBundleIconFile") !== "icon.icns") {
    throw new Error("Missing the system icon catalogue or its legacy fallback");
  }
  for (const asset of ["Assets.car", "icon.icns"]) {
    if (!statSync(join(bundle, "Resources", asset)).size) throw new Error(`Empty application icon resource: ${asset}`);
  }
  console.log(`  • appearance-aware icon verified for ${read("CFBundleName")} (Assets.car and icon.icns)`);
}
