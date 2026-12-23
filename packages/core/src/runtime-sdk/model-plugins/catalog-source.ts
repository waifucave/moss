// The one catalog the core's own readers use (the model tag rules, provider selection, credential slots, the
// session driver): the installed model plugins' catalog (`installModelPlugins`), else the SDK's compiled one, which
// the bundled plugins are generated from. Owner: lane A.
//
// The model MOSS runs itself is in it while this computer has it (`local-model/address.ts`): the SDK names none.
//
// Readers that memoise something derived from the catalog key it by `activeCatalogGeneration()`, which moves
// whenever the catalog does, so a plugin switched off is gone from them at their next read.
import { loadCatalog, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { localModel } from "../../local-model/address";

let source: (() => WinterCatalog | undefined) | undefined;
let last: WinterCatalog | undefined;
let generation = 0;
let withLocal: { base: WinterCatalog; local: WinterCatalog; catalog: WinterCatalog } | undefined;

function joined(base: WinterCatalog, local: WinterCatalog | undefined): WinterCatalog {
  if (local === undefined) return base;
  if (withLocal?.base !== base || withLocal.local !== local) {
    const own = new Set(local.providers.map((p) => p.id));
    withLocal = { base, local, catalog: { ...base, providers: [...base.providers.filter((p) => !own.has(p.id)), ...local.providers], models: [...base.models, ...local.models] } };
  }
  return withLocal.catalog;
}

export function setActiveCatalogSource(fn: (() => WinterCatalog | undefined) | undefined): void {
  source = fn;
}

/** The catalog the sessions resolve against now. */
export function activeCatalog(): WinterCatalog {
  const catalog = joined(source?.() ?? loadCatalog(), localModel()?.catalog);
  if (catalog !== last) {
    last = catalog;
    generation += 1;
  }
  return catalog;
}

/** A number that moves whenever `activeCatalog()` returns another catalog. */
export function activeCatalogGeneration(): number {
  activeCatalog();
  return generation;
}
