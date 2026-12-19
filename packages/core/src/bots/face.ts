// A bot's look, kept as its own (the owner's ruling of 2026-12-18, "fix a bots look on creation"): the shape, colour,
// eyes and temper the faces kit gives its name, and the seed the kit draws the rest from (proportions, eyes' size and
// spacing, breathing), are worked out once and kept, so a rename never changes how it looks.
//
// * **A bot made here** (the person's, a bot's yes'd MakeBot, the move) is written with its whole look (records.ts).
// * **A record that leaves part of it out** (an earlier build's, or one from a computer on one) is completed only where
//   it is read: the views the clients draw from. Nothing is written for it and the bots' sync sees no change, so an edit
//   made on another computer meanwhile is never outrun by a fill. The look the name gives is the same on every computer,
//   so they agree; the completed look is written along with the bot's next real change (an edit here).
// * **A trait already there is never replaced.**
import type { BotFace, BotRecord } from "@waifucave/moss-protocol";
import { makeBot } from "@waifucave/moss-plugin-sdk/faces-kit";

const KEYS = ["shape", "color", "eyes", "temper", "seed"] as const;
type Whole = BotFace & Required<Pick<BotFace, typeof KEYS[number]>>;

function textOf(t: BotRecord["name"]): string {
  return typeof t === "string" ? t : t.en;
}

/**
 * The whole look: each part `face` has, else the one `prior` has (the look held before, so a version or a patch that
 * leaves a part out keeps it), else what the kit draws for this name with the parts so far (a colour the kit moves off a
 * shape it doesn't suit is moved the same way here; the seed is the name's own unless one is kept). A colour given as
 * `#rrggbb` stays as it is. The keys are always in one order.
 */
export function completeFace(name: BotRecord["name"], face?: BotFace | null, prior?: BotFace | null): Whole {
  // Every key the face came with rides along, known or not: a trait a newer build pins is this build's to pass
  // on unchanged, never to drop when the rest of the look is completed here.
  const so: BotFace = { ...(face ?? {}) };
  for (const k of KEYS) {
    const v = face?.[k] ?? prior?.[k];
    if (v !== undefined) (so as Record<string, unknown>)[k] = v;
  }
  if (so.material === undefined && prior?.material !== undefined) so.material = prior.material;
  const made = makeBot(textOf(name), so as Parameters<typeof makeBot>[1]);
  const whole: Record<string, unknown> = {
    shape: so.shape ?? made.shape,
    color: so.color ?? (made.colorName === "custom" ? made.color : made.colorName),
    eyes: so.eyes ?? made.eye.kind,
    temper: so.temper ?? made.temper,
    seed: so.seed ?? made.hash,
  };
  for (const k of Object.keys(so)) if (!(k in whole)) whole[k] = (so as Record<string, unknown>)[k];
  return whole as Whole;
}

/** Whether a face already holds the whole look (nothing to add). */
export function faceComplete(face: BotFace | undefined): boolean {
  return face !== undefined && KEYS.every((k) => face[k] !== undefined);
}

/** The record with its look completed from its own name (and `prior` for parts it leaves out); the same object when
 *  there was nothing to add. */
export function withCompleteFace(record: BotRecord, prior?: BotFace | null): BotRecord {
  if (faceComplete(record.face) && (record.face?.material !== undefined || prior?.material === undefined)) return record;
  return { ...record, face: completeFace(record.name, record.face, prior) };
}

/** Two faces the same, part by part (order aside), unknown traits included. */
export function sameFace(a: BotFace | undefined, b: BotFace | undefined): boolean {
  const keys = new Set<string>([...KEYS, ...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const x = a as Record<string, unknown> | undefined, y = b as Record<string, unknown> | undefined;
  return [...keys].every((k) => x?.[k] === y?.[k]);
}
