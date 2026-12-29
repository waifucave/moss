import { closeSync, copyFileSync, fsyncSync, mkdtempSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

function flush(path: string): void {
  const fd = openSync(path, process.platform === "win32" ? "r+" : "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// Keep the launch path (also the host's recorded path) valid throughout. The
// updater has checked and chmodded the download. Never unlink the running image
// before the new one can take its place, even with a cache on another disk.
function stage(from: string, to: string): void {
  try { renameSync(from, to); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
    copyFileSync(from, to);
  }
}

export function replaceImage(image: string, download: string, place = stage): void {
  if (!isAbsolute(image) || image.includes("\0")) throw new Error("APPIMAGE must be an absolute path");
  const dir = dirname(image);
  const work = mkdtempSync(join(dir, ".moss-update-"));
  const next = join(work, "image");
  try {
    place(download, next);
    flush(next);
    renameSync(next, image);
    if (process.platform === "linux") flush(dir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
