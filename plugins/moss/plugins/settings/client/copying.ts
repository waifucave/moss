// What the devices page says of sent files that lie on one environment only and are still being copied to the main one
// (`library.space`): MOSS's settings and MOSS Code's say the same.
import type { SettingsDevice } from "./types";

export interface LibrarySpace { on: string; /** The files that lie on the main environment. */ files: number; waiting: { computer: string; files: number; noRoom?: true }[] }
const AGAIN_MS = 10_000;

/** Reads it while the devices are shown. The function returned ends that. An engine that keeps no files says nothing. */
export function watchCopying(call: (method: string, params: unknown) => Promise<unknown>, then: (s: LibrarySpace) => void): () => void {
  let live = true, timer: ReturnType<typeof setTimeout> | undefined;
  const read = () => void call("library.space", {}).then((s) => { if (!live) return; then(s as LibrarySpace); timer = setTimeout(read, AGAIN_MS); }, () => undefined);
  read();
  return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
}

/** Of one environment, by its name. */
export function copyingOf(space: LibrarySpace | undefined, name: string): Pick<SettingsDevice, "copying"> {
  const w = space?.waiting.find((x) => x.computer.toLowerCase() === name.toLowerCase());
  return w === undefined ? {} : { copying: { files: w.files, to: space!.on, ...(w.noRoom === undefined ? {} : { noRoom: true as const }) } };
}

/** The files that lie on the main environment only: said before that role is handed on or it leaves (its row's buttons for that). */
export function onlyOnMain(space: LibrarySpace | undefined, name: string): number {
  return space?.on.toLowerCase() === name.toLowerCase() ? space.files : 0;
}
