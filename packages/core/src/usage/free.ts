// What costs the person nothing, so that the usage ledger counts it as 0: it then reads "Free" instead of "not priced", and doesn't make a sum
// "at least this". The catalog's `pricingBasis: "free"` alone doesn't say it, since it also stands at providers reached with a key.
//
// Open: AI Horde, NVIDIA and uncloseai are marked free in the catalog too. What they really charge hasn't been checked, so they keep having no price.
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";
import { isLocalModel } from "../local-model/address";
import { accountProviders } from "../runtime-sdk/account-use";
import { isLocalServerProvider } from "../runtime-sdk/model-plugins/local-servers";

/** A provider whose models come with a plan the person has (a sign-in, or a plan's own key), as the catalog marks it. */
export const withAPlan = (catalog: WinterCatalog, provider: string | undefined): boolean =>
  provider !== undefined && catalog.providers.find((p) => p.id === provider)?.pricingBasis === "subscription";

/** The model MOSS runs itself; and of the providers marked free, a server on the person's own computer and one reached with their MOSS account. */
export function costsNothing(catalog: WinterCatalog, provider: string | undefined): boolean {
  if (provider === undefined) return false;
  if (isLocalModel(provider)) return true;
  if (catalog.providers.find((p) => p.id === provider)?.pricingBasis !== "free") return false;
  return isLocalServerProvider(catalog, provider) || accountProviders().has(provider);
}
