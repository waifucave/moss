// The one spelling of a path that the bundled plugins' files are kept and looked up under.
//
// On Windows a path can be written with short names (`C:\Users\RUNNER~1` for `C:\Users\runneradmin`). `realpathSync` leaves such a name
// as it is; its native form and `node:fs/promises`' `realpath` write it out. The start keeps each file's digest under the written-out
// path, so whoever looks one up asks for that one too: with the short one, no file of the build's own plugins was known in such a home.
import { realpathSync } from "node:fs";

/** A path with its links followed and, on Windows, its short names written out: what `node:fs/promises`' `realpath` answers. */
export const realPathSync: (path: string) => string = process.platform === "win32" ? (path) => realpathSync.native(path) : (path) => realpathSync(path);
