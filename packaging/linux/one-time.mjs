// Every file of a Linux app's folder gets one time, the commit's, before it is packed. Both apps' packages are made from one
// commit, so a file that is the same in both also carries the same time: the install can then keep it once
// (after-install.sh) and the package manager's own check (`rpm -V`) still reads true. A new version has a new time.
import { execFileSync } from "node:child_process";
import { readdirSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** `SOURCE_DATE_EPOCH`, or the commit's time; undefined where neither can be read (then the files keep their own). */
export function packageTime(env = process.env) {
  if (/^\d+$/.test(env.SOURCE_DATE_EPOCH ?? "")) return Number(env.SOURCE_DATE_EPOCH);
  try {
    const said = execFileSync("git", ["log", "-1", "--format=%ct"], { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8" }).trim();
    return /^\d+$/.test(said) ? Number(said) : undefined;
  } catch {
    return undefined;
  }
}

/** Gives every plain file under `folder` the time `seconds`; returns how many. */
export function oneTime(folder, seconds = packageTime()) {
  if (seconds === undefined) return 0;
  let files = 0;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    utimesSync(join(entry.parentPath, entry.name), seconds, seconds);
    files++;
  }
  return files;
}
