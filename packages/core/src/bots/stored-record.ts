// Only a stored face may have a trait name or choice this build cannot draw.
// The maker and the rest of the record keep the protocol's checks, as do edits.
import { z } from "zod";
import { BotFace, BotRecord } from "@waifucave/moss-protocol";

const choice = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).optional();
export const StoredFace = BotFace.extend({
  shape: choice, eyes: choice, temper: choice, material: choice,
  color: z.union([BotFace.shape.color, choice]),
});
export type StoredFace = z.infer<typeof StoredFace>;
export const StoredBot = BotRecord.extend({ face: StoredFace.optional() });
export type StoredBot = z.infer<typeof StoredBot>;

/** Leave unfamiliar choices to the name-based drawing, without touching the stored pins. */
export function drawable(face: StoredFace | undefined): BotFace | undefined {
  if (!face) return undefined;
  const known = { ...face };
  for (const k of ["shape", "color", "eyes", "temper", "material"] as const) {
    if (!BotFace.shape[k].safeParse(known[k]).success) delete known[k];
  }
  return BotFace.parse(known);
}
