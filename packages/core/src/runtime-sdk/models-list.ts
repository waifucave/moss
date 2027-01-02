// `models.list` (protocol sessions area, owner A; lane B pinned the method on `lane/b-m1-registry` with lane A's
// mapping): the models a session can switch to, read-only, for a model picker in the app, the CLI and the phone (the
// remote role). Built from the model plugins' catalog (`activeCatalog()`, the installed plugins' or the SDK's compiled
// one they are generated from), so a provider whose plugin is off is gone from the picker too.
//
// * **Every model of a provider plugin that is on,** signed in or not (`signedIn` says which), less blocked and
//   vendor-retired rows and every row of a blocked provider: a picker never offers what `session.setModel` refuses.
//   One a bot, the session or the default still runs on (`inUse`) is listed all the same, last of its provider: it goes on
//   working, and its picker names it.
// * **Newest first** within each provider (`model-order.ts`).
// * **Only models a session can run:** `llm` providers, and never a row a real turn would refuse tools on
//   (`toolsRefusedFor`), since every MOSS session offers tools.
// * **None of a provider nobody can have here** (`canBeHad`): no place for its key or sign-in, so no model of it could ever answer.
// * **`plugin`** is the plugin that contributes the provider (the installed one's id from its install record, else the
//   bundled `moss/model-<provider>`), and **`providerName`** the name its manifest gives (a `Text`, in the user's
//   locale), else the catalog's.
// * **With `session`,** only the models that session's runtime takes: an agent backend lists its own (lane K), a bot or
//   a coding session on the embedded runtime the whole catalog. An unknown session is `not_found`.
// * **A local server's models are the ones it lists now** (2026-11-24, `local-servers.ts`): with the engine's prober
//   installed, a local-server provider that answers shows its live models in place of its catalog rows (signed in: it
//   takes no key), and one that doesn't answer shows none. `models.list` asks the servers first, on demand.
//
// Owner: lane A. The method's spec is the protocol's (`SESSIONS_METHODS.modelsList`).
import { z } from "zod";
import { choicesOn, recommendsFamily } from "./model-plugins/family-defaults";
import { ModelListing, SESSIONS_METHODS, Text, type SessionOption } from "@waifucave/moss-protocol";
import { modelEnded, type WinterCatalog, type WinterModelDescriptor } from "@waifucave/clover-provider-catalog";
import { ContractError } from "../contracts/common";
import { LOCAL_PROVIDER_ID, localModel } from "../local-model/address";
import { handler, type MethodHandler } from "../rpc/handler";
import { activeCatalog } from "./model-plugins/catalog-source";
import { canBeHad } from "./keychain";
import { newestFirst, newestOf } from "./model-order";
import { modelPluginId } from "./model-plugins/bundled";
import { bedrockModelName } from "./model-plugins/bedrock";
import { CLAUDE_ON_GOOGLE, claudeOnGoogleName } from "./model-plugins/google-cloud";
import { installedModelPlugins } from "./model-plugins";
import { effortVocabularyOf, imagesAcceptedBy, toolsRefusedFor } from "./provider-selection";
import { chatModels, isLocalServerProvider, localModelOffer, localServers, type LocalServerAnswer } from "./model-plugins/local-servers";

/** A model as a picker lists it, and the method: the protocol's own (`SESSIONS_METHODS.modelsList`). */
export { ModelListing };
export const MODELS_LIST = SESSIONS_METHODS.modelsList;

export type ModelsListResult = z.infer<typeof MODELS_LIST.result>;

/** What a session's runtime takes: the catalog (the embedded runtime: bots, side threads, coding sessions), or its own
 *  list (an agent backend's models, lane K). `undefined`: no such session. */
export type SessionModels = { kind: "catalog" } | { kind: "own"; models: readonly ModelListing[]; options?: readonly SessionOption[] };

export interface ModelsListDeps {
  /** Which providers hold a credential now (`credentialPresenceFrom(secrets).byProvider`); read per call. */
  signedIn(): Promise<ReadonlySet<string>> | ReadonlySet<string>;
  /** The user's default model (§6.1), a qualified catalog id. */
  defaultModel?(): string | undefined;
  /** What a session's runtime takes (lanes D and K); without it every session takes the catalog. */
  sessionModels?(session: string): SessionModels | undefined | Promise<SessionModels | undefined>;
  /** The models bots run on now: a vendor-retired one among them stays listed. */
  inUse?(): Iterable<string>;
  /** The model a session has of its own. */
  modelOf?(session: string): string | undefined;
  /** Test seam: the catalog. */
  catalog?: () => WinterCatalog;
}

/** The longest effort list and name the protocol carries; the catalog's are inside both (the test pins it). */
const MAX_EFFORTS = 16;
const MAX_EFFORT_CHARS = 32;

/** The provider's contributing plugin and its name, from the installed model plugins, else the bundled tree's. */
function providerFacts(providerId: string, displayName: string): { plugin: string; providerName: Text } {
  const entry = installedModelPlugins()?.snapshot?.set.byProvider.get(providerId);
  if (entry === undefined) return { plugin: modelPluginId(providerId), providerName: displayName };
  const name = (entry.input.entry as { name?: unknown }).name;
  const parsed = Text.safeParse(name);
  return { plugin: entry.input.pluginId, providerName: parsed.success ? parsed.data : displayName };
}

function effortsOf(row: WinterModelDescriptor): { efforts: string[]; defaultEffort?: string } {
  const vocabulary = (effortVocabularyOf(row) ?? []).filter((e) => e.length > 0 && e.length <= MAX_EFFORT_CHARS).slice(0, MAX_EFFORTS);
  const d = row.reasoning?.defaultEffort;
  return { efforts: vocabulary, ...(d !== undefined && vocabulary.includes(d) ? { defaultEffort: d } : {}) };
}

/**
 * The service tiers a provider's OWN model list shows for the signed-in account, per model (its upstream id): the Codex
 * backend's per-plan tiers (the runtime's Codex adapter `listModels`, `serviceTiers`). `undefined`: not read.
 */
export type AccountTiers = (provider: string) => ReadonlyMap<string, ReadonlySet<string>> | undefined;

let installedAccountTiers: AccountTiers | undefined;
let refreshAccountTiers: (() => Promise<void>) | undefined;

/** The account tier lists' last answers, as installed now (`undefined`: none installed): for the pickers that can't wait on a read. */
export function accountTiersNow(): AccountTiers | undefined {
  return installedAccountTiers;
}

/** The engine's reader of the account tier lists (`account-tiers.ts`); left out, no account-listed mode is offered.
 *  `refresh` is asked before `models.list` lists, as the local servers are. */
export function installAccountTiers(lists: { read: AccountTiers; refresh(): Promise<void> } | undefined): void {
  installedAccountTiers = lists?.read;
  refreshAccountTiers = lists === undefined ? undefined : () => lists.refresh();
}

/**
 * A faster mode's listing facts, by its catalog row's `variant` field ONLY (never its id's ending): its base model's id
 * and the provider's own word for the mode. `undefined`: an ordinary model. `null`: a mode not offered here -- its base
 * row is not in this catalog, or the mode needs the account's own list to show its tier and the list doesn't (or wasn't
 * read).
 */
export function variantOfRow(catalog: WinterCatalog, row: WinterModelDescriptor, accountTiers: AccountTiers | undefined): { model: string; label: string } | undefined | null {
  const variant = row.variant?.value;
  if (variant === undefined) return undefined;
  const base = catalog.models.find((m) => m.providerId === row.providerId && m.upstreamId === variant.of && m.variant === undefined);
  if (base === undefined) return null;
  if (variant.accountListed === true && accountTiers?.(row.providerId)?.get(variant.of)?.has(variant.value) !== true) return null;
  return { model: base.key, label: variant.label.slice(0, MAX_EFFORT_CHARS) };
}

/** The longest model id and name the protocol carries for a live local model. */
const MAX_LOCAL_ID = 200;

/** The day a model's provider ends it, once that is a month or less away: a picker's row says it. A day given only as the earliest possible says nothing. */
export function endsSoon(row: Pick<WinterModelDescriptor, "status" | "endsOn">, now: Date = new Date()): string | undefined {
  const day = row.endsOn;
  if (day === undefined || day.confidence === "inferred" || modelEnded(row, now)) return undefined;
  const from = new Date(`${day.value}T00:00:00Z`);
  const date = from.getUTCDate();
  from.setUTCDate(1);
  from.setUTCMonth(from.getUTCMonth() - 1);
  // The same day a month before, or that month's last.
  from.setUTCDate(Math.min(date, new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0)).getUTCDate()));
  return now >= from ? day.value : undefined;
}

/** Every model a picker may offer, newest first within its provider; a deprecated one only when it is `inUse`, last. `local`: the local servers that answer (the installed prober's
 *  last answer when left out; with no prober, a local server's catalog rows as before). */
export function catalogModelListings(
  catalog: WinterCatalog,
  signedIn: ReadonlySet<string>,
  local: ReadonlyMap<string, LocalServerAnswer> | undefined = localServers()?.answers(),
  accountTiers: AccountTiers | undefined = installedAccountTiers,
  inUse: ReadonlySet<string> = new Set(),
): ModelListing[] {
  const out: ModelListing[] = [];
  for (const p of catalog.providers) {
    if (p.risk.class === "blocked" || p.scope !== "llm" || !canBeHad(p)) continue;
    // The model MOSS runs itself: the one this build carries, while it is on and this computer can run it.
    const own = p.id === LOCAL_PROVIDER_ID ? localModel() : undefined;
    if (p.id === LOCAL_PROVIDER_ID && own === undefined) continue;
    const facts = providerFacts(p.id, p.displayName);
    const families = (catalog.families ?? []).filter(f => recommendsFamily(f, p.id));
    if (local !== undefined && isLocalServerProvider(catalog, p.id)) {
      // Its live models replace its catalog rows; a server that doesn't answer offers none.
      // Only models that can chat: an embedding model a server lists too is left out (`chatModels`).
      for (const m of chatModels(local.get(p.id))) {
        const id = `${p.id}/${m.id}`;
        if (id.length > MAX_LOCAL_ID) continue;
        const name = (m.name ?? m.id).slice(0, MAX_LOCAL_ID);
        out.push({ id, name: name.length > 0 ? name : m.id.slice(0, MAX_LOCAL_ID), provider: p.id, providerName: facts.providerName, plugin: facts.plugin, efforts: [], images: false, signedIn: true });
      }
      continue;
    }
    const tenant = installedModelPlugins()?.snapshot?.tenants?.[p.id];
    // These providers publish no shared model catalogue. Only this person's
    // configured workspace or account can name a model to put in the picker.
    if (p.id === "alibaba-us" || p.id === "siliconflow-cn") {
      const ids = p.id === "alibaba-us" ? (tenant?.modelId ? [tenant.modelId] : []) : accountTiers?.(p.id)?.keys() ?? [];
      for (const name of ids) {
        const id = p.id + "/" + name;
        if (id.length > MAX_LOCAL_ID || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(name)) continue;
        out.push({ id, name, provider: p.id, providerName: facts.providerName, plugin: facts.plugin, efforts: [], images: false, signedIn: signedIn.has(p.id) });
      }
      continue;
    }
    const rows = newestFirst(catalog.models.filter((row) => row.providerId === p.id && (own === undefined || row.key === own.model) && row.status !== "blocked"), catalog);
    const retired = rows.filter((row) => modelEnded(row) && inUse.has(row.key));
    // What a phone shows before "Other models": each family's default and light model, its current ones by its own list, and its newest.
    const usual = new Set(families.flatMap((f) => [
      ...[...choicesOn(p.id, f.id, "default"), ...choicesOn(p.id, f.id, "light")].map((c) => c.model),
      ...f.slots.map((slot) => slot.canonicalModelId),
      newestOf(rows.filter((row) => row.modelFamily === f.id && !modelEnded(row)))?.canonicalModelId ?? "",
    ]));
    for (const row of [...rows.filter((r) => !modelEnded(r)), ...retired]) {
      if (toolsRefusedFor(row)) continue;
      if (p.id === "azure-openai" && tenant?.deployments && !Object.hasOwn(tenant.deployments, row.upstreamId)) continue;
      const variant = variantOfRow(catalog, row, accountTiers);
      if (variant === null) continue;
      const name = row.providerId === "bedrock" && row.modelFamily === "claude" ? bedrockModelName(row) : row.providerId === CLAUDE_ON_GOOGLE ? claudeOnGoogleName(row) : row.displayName || row.upstreamId;
      const prefix = [p.displayName, ...families.map(f => f.id)].find(word =>
        word && name.toLowerCase().startsWith(word.toLowerCase()) && /^[ -]/.test(name.slice(word.length)));
      const shortName = prefix && name.slice(prefix.length + 1).trim();
      out.push({
        id: row.key,
        ...(usual.size ? { usual: usual.has(row.canonicalModelId ?? "") } : {}),
        ...(shortName ? { shortName } : {}),
        name,
        provider: p.id,
        providerName: facts.providerName,
        plugin: facts.plugin,
        ...effortsOf(row),
        images: imagesAcceptedBy(row),
        signedIn: own !== undefined || signedIn.has(p.id),
        ...(variant !== undefined ? { variantOf: variant } : {}),
        ...((day) => (day === undefined ? {} : { endsOn: day }))(endsSoon(row)),
      });
    }
  }
  return out;
}

/** Whether a model can be set for a bot (`bot.setUserLayer`): `offered` when the picker lists it now, or when the user
 *  set an endpoint of their own for its provider (`providers.<id>.baseUrl`) and that provider is on (a local server's
 *  own model names, as the older provider door took them); `starting` when
 *  it isn't listed yet but a plugin that is on contributes its provider and the model plugins haven't finished taking
 *  it in (their start or a rebuild still running: the session reopens on their catalog once it lands); else `absent`.
 *  A model on a local server (2026-11-24): `offered` unless that server was asked and found silent (`not-running`), so a
 *  pick made after its answer expired still holds. */
export type ModelOffer = "offered" | "starting" | "absent" | "not-running";

export function modelOffer(model: string, o: {
  catalog: WinterCatalog;
  /** Whether the model plugins are still starting or rebuilding (not installed yet, or a rebuild running). */
  settling: boolean;
  /** The providers the plugins that are on contribute, by their manifests. */
  contributed(): Iterable<string>;
  /** Whether the user's settings set an endpoint of their own for the provider (`providers.<id>.baseUrl`). */
  userEndpoint?(provider: string): boolean;
}): ModelOffer {
  const local = localModelOffer(o.catalog, model);
  if (local !== undefined) return local;
  if (catalogModelListings(o.catalog, new Set()).some((m) => m.id === model)) return "offered";
  const slash = model.indexOf("/");
  const provider = slash > 0 ? model.slice(0, slash) : "";
  if (provider !== "" && o.userEndpoint?.(provider) === true && o.catalog.providers.some((p) => p.id === provider)) return "offered";
  if (o.settling && provider !== "" && [...o.contributed()].includes(provider)) return "starting";
  return "absent";
}

/** The providers the plugins that are on contribute (`contributes.models[].provider`), by their records. */
export function contributedProviders(records: Iterable<{ enabled?: boolean; manifest?: unknown }>): string[] {
  const out: string[] = [];
  for (const r of records) {
    if (r.enabled === false) continue;
    const models = (r.manifest as { contributes?: { models?: { provider?: unknown }[] } } | undefined)?.contributes?.models ?? [];
    for (const m of models) if (typeof m.provider === "string") out.push(m.provider);
  }
  return out;
}

/** `models.list`'s answer. */
export async function listModels(deps: ModelsListDeps, params: { session?: string }): Promise<ModelsListResult> {
  const def = deps.defaultModel?.();
  const withDefault = (models: readonly ModelListing[], options?: readonly SessionOption[]): ModelsListResult => ({
    models: models.slice(0, 10_000),
    ...(options !== undefined && options.length > 0 ? { options: options.slice(0, 32) } : {}),
    ...(def !== undefined && def.length > 0 && def.length <= 200 ? { default: def } : {}),
  });
  if (params.session !== undefined && deps.sessionModels !== undefined) {
    const takes = await deps.sessionModels(params.session);
    if (takes === undefined) throw new ContractError("not_found", `no session ${params.session}`);
    if (takes.kind === "own") return withDefault(takes.models, takes.options);
  }
  const catalog = (deps.catalog ?? activeCatalog)();
  // The local servers asked first (on demand, cached 30 s): their live models are the ones listed.
  await localServers()?.refresh().catch(() => undefined);
  // And the accounts' own model lists, for the faster modes an account's plan decides (the Codex tiers).
  await refreshAccountTiers?.().catch(() => undefined);
  const session = params.session === undefined ? undefined : deps.modelOf?.(params.session);
  const inUse = new Set([...(deps.inUse?.() ?? []), ...(def === undefined ? [] : [def]), ...(session === undefined ? [] : [session])]);
  return withDefault(catalogModelListings(catalog, await deps.signedIn(), undefined, undefined, inUse));
}

/** The handler lane C's server mounts. */
export function modelsMethods(deps: ModelsListDeps): Record<string, MethodHandler> {
  return {
    [MODELS_LIST.name]: handler(MODELS_LIST, (params) => listModels(deps, params)),
  };
}
