// `ComputerView.command`: the command line other apps on this computer use to reach MOSS, filled in when a plugin asks
// (`computers.list`, `computers.get`, `computers.watch`), on the row of the computer the answering engine runs on and no other.
// It is never written to the registry, never synced and never part of the hello another computer gets of this one.
//
// It is the engine's own home copy (`<home>/bin/daemon/moss-core`, update/engine-copy.ts), a path every update rewrites in place,
// and only while the running engine IS that copy: from source, or an engine started from anywhere else, it is absent.
import { realpathSync } from "node:fs";
import type { ComputerView } from "@waifucave/moss-protocol";
import { engineBinaryPath } from "../update/engine-copy";

/** The home copy's path when `execPath` is that copy (compared by real path), else undefined. */
export function ownEngineCommand(home: string | undefined, execPath: string = process.execPath, platform: NodeJS.Platform = process.platform): string | undefined {
  if (home === undefined) return undefined;
  const copy = engineBinaryPath(home, platform);
  try {
    const a = realpathSync.native(copy);
    const b = realpathSync.native(execPath);
    const same = platform === "win32" || platform === "darwin" ? a.toLowerCase() === b.toLowerCase() : a === b;
    return same ? copy : undefined;
  } catch {
    return undefined;
  }
}

/** A view for a plugin's answer: this computer's own row gets `command` (when there is one), every other row is as it is. */
export function withOwnCommand(view: ComputerView, selfName: string, command: () => string | undefined): ComputerView {
  if (view.name !== selfName) return view;
  const c = command();
  return c === undefined ? view : { ...view, command: c };
}
