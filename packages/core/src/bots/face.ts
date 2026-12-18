// A bot's look, kept as its own (the owner's ruling of 2026-12-18, "fix a bots look on creation"): the shape, colour,
// eyes and temper the faces kit gives its name are worked out once and stored in its record, so a rename never changes
// how it looks. The store (records.ts) completes every record it writes or takes in: a new bot (the person's, a bot's
// yes'd MakeBot, the move), one from another of the person's computers, one back from the archive, and, once at the
// start, a record an earlier build wrote with traits left out. A trait already there is never replaced.
import type { BotFace, BotRecord } from "@waifucave/moss-protocol";
import { makeBot } from "@waifucave/moss-plugin-sdk/faces-kit";

const KEYS = ["shape", "color", "eyes", "temper"] as const;

function textOf(t: BotRecord["name"]): string {
  return typeof t === "string" ? t : t.en;
}

/**
 * The face with all four traits: each one `face` has, else the one `prior` has (the record's own, so a version or a patch
 * that leaves a trait out keeps it), else what the kit draws for this name with the traits so far (a colour the kit
 * moves off a shape it doesn't suit is moved the same way here). A colour given as `#rrggbb` stays as it is. The keys are
 * always in one order, so two completed faces compare as text.
 */
export function completeFace(name: BotRecord["name"], face?: BotFace | null, prior?: BotFace | null): Required<BotFace> {
  const so: BotFace = {};
  for (const k of KEYS) {
    const v = face?.[k] ?? prior?.[k];
    if (v !== undefined) (so as Record<string, string>)[k] = v;
  }
  const made = makeBot(textOf(name), so);
  return {
    shape: so.shape ?? made.shape,
    color: so.color ?? (made.colorName === "custom" ? made.color : made.colorName),
    eyes: so.eyes ?? made.eye.kind,
    temper: so.temper ?? made.temper,
  } as Required<BotFace>;
}

/** Whether a record's face already has all four traits (nothing to add). */
export function faceComplete(face: BotFace | undefined): boolean {
  return face !== undefined && KEYS.every((k) => typeof face[k] === "string");
}

/** The record with its face completed from its own name; the same object when there was nothing to add. */
export function withCompleteFace(record: BotRecord, prior?: BotFace | null): BotRecord {
  if (faceComplete(record.face)) return record;
  const face = completeFace(record.name, record.face, prior);
  return { ...record, face };
}

/** Two faces the same, trait by trait (order aside). */
export function sameFace(a: BotFace | undefined, b: BotFace | undefined): boolean {
  return KEYS.every((k) => a?.[k] === b?.[k]);
}
