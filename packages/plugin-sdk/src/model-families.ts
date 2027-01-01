// The order of a list a person picks a model for pictures, voices, listening or talking from: by family, newest first in each, and one model's providers one
// after the other. It is the catalog's own order (`family-models.ts`, generated from it), as the chat models have theirs from the engine; the apps draw a list as
// it comes. For a plugin's host half.
import { FAMILY_MODELS } from "./family-models";

export type FamilyKind = keyof typeof FAMILY_MODELS;

/** Whose family a choice's model is of, as a choice says it (`SettingChoiceAnswer`). */
export interface ModelFamily {
  family: { id: string; name: string };
  maker: string;
  /** The model's own id, the same at every provider that serves it. */
  model: string;
}

const places = new Map<FamilyKind, Map<string, ModelFamily & { at: number }>>();
function placesOf(kind: FamilyKind): Map<string, ModelFamily & { at: number }> {
  let of = places.get(kind);
  if (of === undefined) {
    of = new Map();
    for (const f of FAMILY_MODELS[kind]) for (const [model, ids] of Object.entries(f.models)) for (const id of ids) of.set(id, { family: { id: f.id, name: f.name }, maker: f.maker, model, at: of.size });
    places.set(kind, of);
  }
  return of;
}

/** The family of a provider's model (`<provider>/<its id there>`); undefined for one the catalog doesn't have. */
export function familyOf(kind: FamilyKind, id: string): ModelFamily | undefined {
  const p = placesOf(kind).get(id);
  return p === undefined ? undefined : { family: p.family, maker: p.maker, model: p.model };
}

/** The one model a provider has of this kind, by its id; undefined where it has none or several. */
export function onlyModelOf(kind: FamilyKind, provider: string): string | undefined {
  const ids = [...placesOf(kind).keys()].filter((id) => id.startsWith(`${provider}/`));
  return ids.length === 1 ? ids[0] : undefined;
}

/** `rows` by family, newest first in each. One the catalog doesn't have comes after them, where it stood among its like. */
export function inFamilyOrder<R>(kind: FamilyKind, rows: readonly R[], idOf: (row: R) => string | undefined): R[] {
  const of = placesOf(kind);
  const at = (r: R): number => of.get(idOf(r) ?? "")?.at ?? of.size;
  return [...rows].sort((a, b) => at(a) - at(b));
}
