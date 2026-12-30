// What a patch for another environment (`tree.patch`) is refused with, on both ends.
import { TREE_PATCH_BYTES_MAX, TREE_PATCH_FILES_MAX, TREE_PATCH_PATHS_MAX, type TreePatchChange } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";

export const olderForPatch = (computer: string): string => `${computer} needs a newer MOSS to take a patch: update MOSS there, or change the files one by one`;
export const patchMayBeDone = (computer: string): string => `the link to ${computer} was lost while the patch was on its way: it may have been done there, all of it or nothing. Send the same patch again to find out`;

/** A patch no single call carries, refused in words before it is sent and before any card (and by the one it is sent to). A text takes its own bytes in a
 *  link message, whatever is in it (`links/codec.ts`), so the texts' size is the limit. */
export function patchFits(changes: readonly TreePatchChange[]): void {
  const files = changes.length;
  if (files === 0) throw new ContractError("invalid", "the patch changes nothing");
  if (files > TREE_PATCH_FILES_MAX) throw new ContractError("invalid", `this patch changes ${files} files, and one to another environment changes at most ${TREE_PATCH_FILES_MAX}; send it as several`, { reason: "too_large" });
  if (changes.reduce((n, c) => n + c.path.length + (c.from?.path.length ?? 0), 0) > TREE_PATCH_PATHS_MAX) throw new ContractError("invalid", "the paths in this patch are too long together; send it as several", { reason: "too_large" });
  const size = changes.reduce((n, c) => n + [c.was, c.now, c.from?.was].reduce<number>((m, t) => m + (typeof t === "string" ? Buffer.byteLength(t, "utf8") : 0), 0), 0);
  if (size > TREE_PATCH_BYTES_MAX) {
    throw new ContractError("invalid", `the files of this patch are too large together: before and after they come to ${(size / 1024 / 1024).toFixed(1)} MB, and one patch to another environment carries at most ${TREE_PATCH_BYTES_MAX / 1024 / 1024} MB; send it as several, or change a big file with a command there`, { reason: "too_large", max: TREE_PATCH_BYTES_MAX, bytes: size });
  }
}
