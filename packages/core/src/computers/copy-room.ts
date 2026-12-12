// The one check before a file is COPIED instead of renamed (the two disks differ): a rename of any size needs no room,
// a copy needs the file's size free on the target's disk. Refused plainly, naming both sizes, before a byte is written.
import { statfsSync } from "node:fs";

/** A size as a person reads it: 3.4 GB, 120.0 MB. */
export function bytesText(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} bytes`;
}

/** What is free for a non-privileged writer on the disk holding `dir` (available blocks times the block size), or
 *  undefined when the disk can't say. */
export function freeBytesOn(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    const n = Number(s.bavail) * Number(s.bsize);
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/** The copy was refused before it began: the file doesn't fit where it was to go. */
export class NoRoomToCopy extends Error {
  readonly code = "ENOSPC";
  constructor(readonly size: number, readonly free: number) {
    super(`it is ${bytesText(size)} and would have to be copied to another disk, which has ${bytesText(free)} free`);
  }
}

/** Throws `NoRoomToCopy` when `size` bytes won't fit on the disk holding `dir`. A disk that can't say how much is free
 *  is let through (the copy itself then fails if it must). `free` is a test seam. */
export function checkRoomToCopy(size: number, dir: string, free: (dir: string) => number | undefined = freeBytesOn): void {
  const room = free(dir);
  if (room !== undefined && size > room) throw new NoRoomToCopy(size, room);
}
