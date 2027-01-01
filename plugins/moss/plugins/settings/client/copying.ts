// What the devices page says of sent files that lie on one environment only and are still being copied to the main one
// (`library.space`): MOSS's settings and MOSS Code's say the same.
import type { SettingsDevice } from "./types";

export interface LibrarySpace { on: string; /** The files that lie on the main environment. */ files: number; /** That one can't be reached now. */ away?: true; waiting: { computer: string; files: number; noRoom?: true; damaged?: number }[] }
const AGAIN_MS = 10_000;

/** Reads it while the devices are shown. The function returned ends that. A read that got no answer is made again. */
export function watchCopying(call: (method: string, params: unknown) => Promise<unknown>, then: (s: LibrarySpace) => void): () => void {
  let live = true, timer: ReturnType<typeof setTimeout> | undefined;
  const read = () => void call("library.space", {}).then((s) => { if (!live) return; then(s as LibrarySpace); timer = setTimeout(read, AGAIN_MS); }, () => { if (live) timer = setTimeout(read, AGAIN_MS); });
  read();
  return () => { live = false; if (timer !== undefined) clearTimeout(timer); };
}

/** Of one environment, by its name: what waits or is damaged there, and of the main one what lies only there. */
export function filesOf(space: LibrarySpace | undefined, name: string): Pick<SettingsDevice, "copying" | "only"> {
  if (space === undefined) return {};
  const w = space.waiting.find((x) => x.computer.toLowerCase() === name.toLowerCase());
  return {
    ...(w === undefined ? {} : { copying: { files: w.files, to: space.on, ...(w.noRoom === undefined ? {} : { noRoom: true as const }), ...(w.damaged === undefined ? {} : { damaged: w.damaged }) } }),
    ...(space.on.toLowerCase() === name.toLowerCase() ? { only: space.away === true ? "off" as const : space.files } : {}),
  };
}
