// The service tiers a provider's OWN model list shows for the signed-in account (2026-12-10, the faster modes): the
// Codex backend offers Fast and Ultrafast per plan, so a catalog row that is a faster mode with `accountListed` (its
// `variant` field) is offered in `models.list` only where this account's list shows the tier.
//
// Read on demand only (`models.list` asks before it lists), through the provider's own adapter (the model plugin's, as
// MOSS's internal jobs reach it) with the account's stored sign-in, and kept a while per provider. A provider with no
// sign-in, or whose list can't be read, has no answer, and its account-listed modes are not offered.
import type { WinterCatalog } from "@waifucave/clover-provider-catalog";
import type { ModelCatalogResult } from "@waifucave/clover-provider-runtime";
import type { AccountTiers } from "../models-list";

/** How long an answer is kept before the next ask reads the list again. */
export const ACCOUNT_TIERS_TTL_MS = 10 * 60_000;
/** How long a failed read is remembered: until then `models.list` doesn't wait on that provider's list again. */
export const ACCOUNT_TIERS_FAILED_RETRY_MS = 45_000;
/** How long one read may take. */
const READ_TIMEOUT_MS = 10_000;

/** The providers with a faster mode that needs the account's list (a row's `variant.accountListed`). */
export function accountListedProviders(catalog: WinterCatalog): string[] {
  const providers = new Set(catalog.models.filter((m) => m.variant?.value.accountListed === true).map((m) => m.providerId));
  if (catalog.providers.some(p => p.id === "siliconflow-cn" && p.risk.class !== "blocked")) providers.add("siliconflow-cn");
  return [...providers];
}

/** The tiers per model id a discovery answer carries (`serviceTiers`), bounded. */
export function tiersOf(result: ModelCatalogResult, provider?: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of result.models.slice(0, 1_000)) {
    if (typeof m.id !== "string") continue;
    if (provider === "siliconflow-cn") {
      if (!/(?:embedding|rerank|text-to-image|speech|whisper)/i.test(m.id)) out.set(m.id, new Set());
      continue;
    }
    if (!Array.isArray(m.serviceTiers)) continue;
    out.set(m.id, new Set(m.serviceTiers.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 64).slice(0, 16)));
  }
  return out;
}

export class AccountTierLists {
  readonly #answers = new Map<string, { at: number; tiers: Map<string, Set<string>> }>();
  readonly #pending = new Map<string, Promise<void>>();
  /** When a provider's last read failed (a sign-in there, its list not readable). */
  readonly #failedAt = new Map<string, number>();

  constructor(private readonly o: {
    /** The providers to ask (those with an account-listed mode in the catalog now). */
    providers(): readonly string[];
    /** The provider's own model list for the signed-in account; `undefined` when there is no sign-in. */
    list(provider: string, signal: AbortSignal): Promise<ModelCatalogResult | undefined>;
    now?: () => number;
  }) {}

  /** The last answer for `provider`, while it is fresh. */
  readonly read: AccountTiers = (provider) => {
    const kept = this.#answers.get(provider);
    if (kept === undefined || (this.o.now ?? Date.now)() - kept.at > ACCOUNT_TIERS_TTL_MS) return undefined;
    return kept.tiers;
  };

  /** Reads each provider's list whose answer is missing or stale (one read at a time per provider), except one whose last
   *  read failed less than `ACCOUNT_TIERS_FAILED_RETRY_MS` ago. Never throws. */
  async refresh(): Promise<void> {
    const now = (this.o.now ?? Date.now)();
    const due = (p: string): boolean => {
      if (this.read(p) !== undefined) return false;
      const failed = this.#failedAt.get(p);
      return failed === undefined || now - failed > ACCOUNT_TIERS_FAILED_RETRY_MS;
    };
    await Promise.all(this.o.providers().map((p) => (due(p) ? this.#readOne(p) : undefined)));
  }

  #readOne(provider: string): Promise<void> {
    const running = this.#pending.get(provider);
    if (running !== undefined) return running;
    const run = (async () => {
      const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
      try {
        const result = await this.o.list(provider, signal);
        if (result === undefined) this.#answers.delete(provider);
        else this.#answers.set(provider, { at: (this.o.now ?? Date.now)(), tiers: tiersOf(result, provider) });
        this.#failedAt.delete(provider);
      } catch {
        this.#answers.delete(provider);
        this.#failedAt.set(provider, (this.o.now ?? Date.now)());
      } finally {
        this.#pending.delete(provider);
      }
    })();
    this.#pending.set(provider, run);
    return run;
  }
}
