// A stand-in for a signed app bundle placed beside the engine as a FOLDER entry (`SidecarSpec`'s `folder`): `<name>/Contents/MacOS/x`
// (an executable) and `<name>/Contents/Info.plist`, both naming `tag`. The entries here are test specs under a name that is not
// the real one ("MOSS Screen.app", `engineSidecars`' own folder entry), so the engine-copy tests hand the spec list in and the
// real entry stays what the default list says.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SidecarSpec } from "../../../src/bundled-identities";

export const SCREEN_NAME = "Stand-In.app";
const IDENTIFIER = { dist: "com.waifucave.moss.core.screen", dev: "com.waifucave.moss.core.screen.dev" } as const;
/** A required folder entry. */
export const SCREEN: SidecarSpec = { file: SCREEN_NAME, identifier: IDENTIFIER, folder: true };
/** The same entry, optional (a bundle without it is still a whole engine). */
export const SCREEN_OPTIONAL: SidecarSpec = { file: SCREEN_NAME, identifier: IDENTIFIER, folder: true, optional: true };

/** Writes `<daemonDir>/<name>` with its executable and Info.plist, each naming `tag`; returns the folder's path. */
export function writeFolderEntry(daemonDir: string, tag: string, name: string = SCREEN_NAME): string {
  const folder = join(daemonDir, name);
  mkdirSync(join(folder, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(folder, "Contents", "MacOS", "x"), `#!/bin/sh\n# ${tag}\n`);
  chmodSync(join(folder, "Contents", "MacOS", "x"), 0o755);
  writeFileSync(join(folder, "Contents", "Info.plist"), `${tag}\n`);
  return folder;
}
