// The order of a list a person picks a model from where the models are no language models: by family, newest first in each, and one model's providers one after the
// other. It is the catalog's own order, as the chat models have theirs from the engine; the apps draw a list as it comes. For a plugin's host half: its folder holds
// the families of the kinds it lists (`family-models.json`, which `packages/core/src/runtime-sdk/model-plugins/generate.ts` writes from the catalog, whose own file
// is ten megabytes), and this reads them.

/** One family: its models, newest first, each with its own id and who serves it (`<provider>/<its id there>`). */
export interface FamilyRow { id: string; name: string; maker: string; models: readonly { id: string; at: readonly string[] }[] }

/** Whose family a choice's model is of, as a choice says it (`SettingChoiceAnswer`). */
export interface ModelFamily {
  family: { id: string; name: string };
  maker: string;
  /** The model's own id, the same at every provider that serves it. */
  model: string;
}

export interface ModelFamilies {
  /** The family of a provider's model (`<provider>/<its id there>`); undefined for one the catalog doesn't have. */
  of(id: string): ModelFamily | undefined;
  /** The one model a provider has of this kind, by its id; undefined where it has none or several. */
  only(provider: string): string | undefined;
  /** `rows` by family, newest first in each. One the catalog doesn't have comes after them, where it stood among its like. */
  order<R>(rows: readonly R[], idOf: (row: R) => string | undefined): R[];
}

/** The families of one kind, from a plugin's `family-models.json`. */
export function modelFamilies(rows: readonly FamilyRow[]): ModelFamilies {
  const places = new Map<string, ModelFamily & { at: number }>();
  for (const f of rows) for (const { id: model, at } of f.models) for (const id of at) places.set(id, { family: { id: f.id, name: f.name }, maker: f.maker, model, at: places.size });
  return {
    of: (id) => {
      const p = places.get(id);
      return p === undefined ? undefined : { family: p.family, maker: p.maker, model: p.model };
    },
    only: (provider) => {
      const ids = [...places.keys()].filter((id) => id.startsWith(`${provider}/`));
      return ids.length === 1 ? ids[0] : undefined;
    },
    order: (list, idOf) => {
      const at = (r: (typeof list)[number]): number => places.get(idOf(r) ?? "")?.at ?? places.size;
      return [...list].sort((a, b) => at(a) - at(b));
    },
  };
}
