// The person's default model, computed from the providers they added (the owner, 2026-11-20: "we should kind of compute
// the default model by the providers the user added, if he added just one we either compute it from there or give him a
// picker to chose right there"). Pure: the providers the person has come in as a set, read by the caller from the
// credential store and the plugins' sign-ins; nothing here reads a key.
//
// The rule (the reviewer's, 2026-11-21): a model the settings file names is the person's, and the engine never changes it
// on its own, with exactly four exceptions, each written only after a COMPLETE read of the providers (the plugins
// started and their sign-ins read, and no credential slot's probe failed):
//   (i)   no model is named at all;
//   (ii)  the named model is the old fixed default every older build wrote into a fresh home (`LEGACY_DEFAULT_MODEL`)
//         and no Codex credential is there: that file was never a choice;
//   (iii) the person removed the named model's provider in this run (`credential.remove`, a plugin's sign-out);
//   (iv)  once per home: the named model is a family's older default at the effort the engine wrote with it, and the owner gave
//         the family another (`MOVED_DEFAULTS`, 2026-12-23: Opus 5.5 to 5.6). A bot or session with a model of its own keeps it.
// In (i) to (iii) the default becomes the one provider's recommended model, or none when there isn't exactly one provider.
// Otherwise a named model whose provider isn't seen stays on disk: the state says the default's provider isn't signed
// in (not ready), turns are refused with the sentence that leads back, and once the credential is there again the
// named model is simply the default again. A read that isn't complete honours a named model (it may be one whose
// provider the read missed) and writes nothing. A keyless local provider (a bundled model plugin that takes no key) and
// a plugin-served provider count as had for a named model.
//
// The recommended model is the provider's family's ONE default (a model and an effort, `FAMILY_DEFAULTS`, the owner's
// for Claude and GPT) as that provider serves it: a family whose `vendorProviders` names the provider, in catalog order,
// and in it a row of that provider whose canonical id is the family's default, or else the first of its fallbacks
// (`then`, 2026-11-24), which a session can run and which is not weak (a weak model is never a default:
// `family-defaults.ts`). A provider that is no family's vendor (an aggregator, a local server), or that serves none of its
// family's list, recommends nothing, and the person picks.
import { modelEnded, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import { effortVocabularyOf, toolsRefusedFor } from "./runtime-sdk/provider-selection";
import { ALONE_DEFAULTS, choicesOf, FAMILY_DEFAULTS, MOVED_DEFAULTS } from "./runtime-sdk/model-plugins/family-defaults";

/** The harness's provider-less test doubles (`winter-test/*`): always "had", they need no key. */
const TEST_PREFIX = "winter-test/";

export function providerOfTag(tag: string): string | undefined {
  const slash = tag.indexOf("/");
  return slash > 0 ? tag.slice(0, slash) : undefined;
}

/** Whether the person has the provider a tag names. */
export function hasProviderOf(tag: string, present: ReadonlySet<string>): boolean {
  if (tag.startsWith(TEST_PREFIX)) return true;
  const p = providerOfTag(tag);
  return p !== undefined && present.has(p);
}

/** A recommended default: a model and the effort written with it (absent where the row takes no such effort). */
export interface Recommendation {
  model: string;
  effort?: string;
}

/** The families whose `vendorProviders` name this provider and that declare a default, in catalog order. */
function familiesOf(catalog: Pick<WinterCatalog, "families">, providerId: string): string[] {
  return (catalog.families ?? []).filter((f) => (f.vendorProviders ?? []).includes(providerId) && FAMILY_DEFAULTS[f.id] !== undefined).map((f) => f.id);
}

/** A weak model is never recommended (`family-defaults.ts`): the catalog's hand-set class, and a row that states none
 *  is weak (the agent SDK's own reading, `WinterModelDescriptor.strength`). */
export function isWeak(row: { strength?: string }): boolean {
  return row.strength !== "strong" && row.strength !== "medium";
}

/** A family's recommendation on this provider: the FIRST of its default and fallbacks (`choicesOf`) the provider serves,
 *  not blocked, not deprecated, tools not refused, never weak, never a faster mode; or none. */
export function recommendedFor(catalog: Pick<WinterCatalog, "families" | "models">, providerId: string, familyId: string): Recommendation | undefined {
  for (const def of choicesOf(FAMILY_DEFAULTS[familyId])) {
    // Never a faster mode's row (its `variant` field): a recommendation is the model at its standard speed.
    const row = catalog.models.find((m) => m.providerId === providerId && m.canonicalModelId === def.model && m.variant === undefined
      && m.status !== "blocked" && !modelEnded(m) && !toolsRefusedFor(m) && !isWeak(m));
    if (row === undefined) continue;
    const efforts = effortVocabularyOf(row) ?? [];
    return { model: row.key, ...(def.effort !== undefined && efforts.includes(def.effort) ? { effort: def.effort } : {}) };
  }
  return undefined;
}

/** A provider's recommended default from its families' (see the header), the first family in catalog order that has one. */
export function recommended(catalog: Pick<WinterCatalog, "families" | "models">, providerId: string): Recommendation | undefined {
  for (const familyId of familiesOf(catalog, providerId)) {
    const r = recommendedFor(catalog, providerId, familyId);
    if (r !== undefined) return r;
  }
  return undefined;
}

/** A provider's recommended model alone. */
export function recommendedModel(catalog: Pick<WinterCatalog, "families" | "models">, providerId: string): string | undefined {
  return recommended(catalog, providerId)?.model;
}

/** The effort a picked model starts with: its family's default effort when it is that family's default model, or the one that stands in for it
 *  (`then`: Opus 5.5), else none. */
export function defaultEffortFor(catalog: Pick<WinterCatalog, "families" | "models">, tag: string): string | undefined {
  const provider = providerOfTag(tag);
  if (provider === undefined) return undefined;
  const rec = recommended(catalog, provider);
  if (rec?.model === tag) return rec.effort;
  if (aloneDefault(provider)?.model === tag) return aloneDefault(provider)!.effort;
  const row = catalog.models.find((m) => m.key === tag);
  const family = row === undefined || row.variant !== undefined ? undefined : familiesOf(catalog, provider).find((id) => id === row.modelFamily);
  const entry = family === undefined ? undefined : FAMILY_DEFAULTS[family];
  return entry === undefined ? undefined : choicesOf(entry).find((c) => c.model === row!.canonicalModelId)?.effort;
}

/** Exception (iv): what a home's named default moves to, once, or undefined: it is a family's older default at that default's effort, on a provider
 *  that serves the new one. */
export function movedDefault(catalog: Pick<WinterCatalog, "families" | "models">, stored: string | undefined, effort: string | undefined): Recommendation | undefined {
  const provider = stored === undefined ? undefined : providerOfTag(stored);
  const row = provider === undefined ? undefined : catalog.models.find((m) => m.key === stored);
  if (provider === undefined || row === undefined || row.variant !== undefined) return undefined;
  for (const id of familiesOf(catalog, provider)) {
    const move = MOVED_DEFAULTS[id];
    if (move === undefined || row.canonicalModelId !== move.from.model || effort !== move.from.effort) continue;
    const next = recommendedFor(catalog, provider, id);
    if (next !== undefined && catalog.models.find((m) => m.key === next.model)?.canonicalModelId === move.to) return next;
  }
  return undefined;
}

export type DefaultSource = "chosen" | "computed";

export interface DefaultAnswer {
  /** The default model now, or absent. */
  model?: string;
  /** Its effort: the settings' for a named one, the recommendation's for a computed one. */
  effort?: string;
  /** `chosen`: the settings file names it; `computed`: the one provider's recommended model, not written yet. */
  source?: DefaultSource;
  /** A named model kept on disk whose provider a complete read didn't see (no `model` then). */
  signedOut?: string;
}

/** The old fixed default every build before the setup guide wrote into a fresh home, chosen or not. */
export const LEGACY_DEFAULT_MODEL = "codex-oauth/gpt-5.6-sol";

/** What a read of the providers saw. `complete`: the plugins had started and their sign-ins were read, and no slot's
 *  probe failed; only a complete read may write. `keyless`: providers that need no key (a bundled local model plugin),
 *  had for a named model only, never counted as an added provider. */
export interface ProvidersRead {
  present: ReadonlySet<string>;
  complete: boolean;
  keyless?: ReadonlySet<string>;
  /** Bundled remote providers nobody can add (no key entry, no slot, not local): a default named on one is no default. */
  unsignable?: ReadonlySet<string>;
}

export interface DefaultOptions {
  storedEffort?: string;
  /** Whether the read is complete (default true). */
  complete?: boolean;
  keyless?: ReadonlySet<string>;
  unsignable?: ReadonlySet<string>;
}

/** Whether a named model is on a provider nobody can add (2026-11-24: a remote keyless service whose beta closed): such a
 *  default is no default, so the computed one (the one provider's recommended model) takes its place, exactly as for the
 *  untouched legacy default, and the guide never asks to "sign in again" to a provider that has no sign-in. */
export function isUnsignableNamed(stored: string | undefined, unsignable: ReadonlySet<string> | undefined): boolean {
  const p = stored === undefined ? undefined : providerOfTag(stored);
  return p !== undefined && unsignable !== undefined && unsignable.has(p);
}

/** Whether a named model is the untouched older default: the legacy tag with no Codex credential. */
export function isUntouchedLegacy(stored: string | undefined, present: ReadonlySet<string>): boolean {
  return stored === LEGACY_DEFAULT_MODEL && !present.has("codex-oauth");
}

function namedIsHad(stored: string, present: ReadonlySet<string>, keyless: ReadonlySet<string> | undefined): boolean {
  if (hasProviderOf(stored, present)) return true;
  const p = providerOfTag(stored);
  return p !== undefined && keyless !== undefined && keyless.has(p);
}

/** What a provider that is all the person has gives them as the default though it recommends nothing beside others (`ALONE_DEFAULTS`). */
export function aloneDefault(provider: string): Recommendation | undefined {
  const own = ALONE_DEFAULTS[provider];
  return own === undefined ? undefined : { model: own.model, ...(own.effort === undefined ? {} : { effort: own.effort }) };
}

/** The one provider's recommended model, or none. */
function computed(present: ReadonlySet<string>, recommend: (provider: string) => Recommendation | undefined): DefaultAnswer {
  if (present.size !== 1) return {};
  const only = [...present][0]!;
  const rec = recommend(only) ?? aloneDefault(only);
  return rec === undefined ? {} : { model: rec.model, source: "computed", ...(rec.effort !== undefined ? { effort: rec.effort } : {}) };
}

/** The default now (see the header). `signedOut` names a named model kept on disk whose provider a complete read didn't
 *  see: there is no default to answer with until it is back. */
export function effectiveDefault(stored: string | undefined, present: ReadonlySet<string>, recommend: (provider: string) => Recommendation | undefined, o: DefaultOptions = {}): DefaultAnswer {
  const complete = o.complete ?? true;
  if (stored !== undefined && !isUntouchedLegacy(stored, present) && !isUnsignableNamed(stored, o.unsignable)) {
    if (!complete || namedIsHad(stored, present, o.keyless)) return { model: stored, source: "chosen", ...(o.storedEffort !== undefined ? { effort: o.storedEffort } : {}) };
    return { signedOut: stored };
  }
  return computed(present, recommend);
}

/** What the engine writes as the default after a read, or `undefined` to write nothing. `removed`: providers the
 *  person removed in this run (exception iii). Only a complete read writes; `clear` takes the named model away when
 *  its provider was removed and no single provider's recommendation replaces it. */
export type SettleAction = { kind: "write"; model: string; effort?: string } | { kind: "clear" };

export function settledDefault(stored: string | undefined, read: ProvidersRead, recommend: (provider: string) => Recommendation | undefined, removed: ReadonlySet<string> = new Set()): SettleAction | undefined {
  if (!read.complete) return undefined;
  const p = stored === undefined ? undefined : providerOfTag(stored);
  const removedNamed = stored !== undefined && p !== undefined && removed.has(p) && !namedIsHad(stored, read.present, read.keyless);
  const unsignableNamed = isUnsignableNamed(stored, read.unsignable);
  if (stored !== undefined && !isUntouchedLegacy(stored, read.present) && !removedNamed && !unsignableNamed) return undefined;
  const next = computed(read.present, recommend);
  if (next.model !== undefined) return next.model === stored ? undefined : { kind: "write", model: next.model, ...(next.effort !== undefined ? { effort: next.effort } : {}) };
  return removedNamed || unsignableNamed ? { kind: "clear" } : undefined;
}

/** What is missing before a first reply can come: a provider, then a default model; or the named default's provider
 *  isn't signed in. */
export type SetupMissing = "provider" | "model" | "default-provider";

export function setupMissing(present: ReadonlySet<string>, answer: DefaultAnswer): SetupMissing[] {
  // A named model whose provider isn't had, in a home with no provider at all (2026-11-24: a fresh home whose only "provider"
  // was a remote keyless service that now needs a key): the person adds a provider, not "signs in again".
  if (answer.signedOut !== undefined) return present.size === 0 ? ["provider", "model"] : ["default-provider"];
  if (present.size === 0 && answer.model === undefined) return ["provider", "model"];
  return answer.model === undefined ? ["model"] : [];
}

/** The plain sentence a turn that needs a model and has none is refused with: it leads to adding a provider or picking
 *  a model. */
export const NO_DEFAULT_MODEL_REASON = "There's no model to answer with yet: add a model provider (a key or a sign-in), sign in again to your default model's provider, or pick a default model, in Settings or the setup guide.";

/** The sentence for a home whose every provider serves only models that are no family's default because they are weak
 *  (a Llama-only host: DeepInfra, Together; 2026-11-24): nothing was recommended, and the person can still pick one. */
export const NO_RECOMMENDED_DEFAULT_REASON = "No default model was picked for you: the models your provider serves are not recommended as a default (each is marked weak, less reliable when it acts for you). You can still pick one as your default in Settings or the setup guide, or add another provider.";

/** Whether every provider the person has belongs only to families that declare no default (their vendors serve only weak
 *  models), so nothing is recommended for that reason and not because the provider is an aggregator or a local server. */
export function onlyWeakFamilies(catalog: Pick<WinterCatalog, "families">, present: ReadonlySet<string>): boolean {
  if (present.size === 0) return false;
  for (const p of present) {
    const fams = (catalog.families ?? []).filter((f) => (f.vendorProviders ?? []).includes(p));
    if (fams.length === 0 || fams.some((f) => FAMILY_DEFAULTS[f.id] !== undefined)) return false;
  }
  return true;
}

let noDefaultContext: (() => { catalog: Pick<WinterCatalog, "families">; present: ReadonlySet<string>; localNotHere?: string } | undefined) | undefined;
/** The engine says where the person's providers are read from (the setup service), so a refusal names the right case. */
export function setNoDefaultModelContext(fn: typeof noDefaultContext): void {
  noDefaultContext = fn;
}

/** The plain sentence a turn with no model is refused with: the local model, which would answer and isn't here yet, and the weak-only case have
 *  their own, else the general one. */
export function noDefaultModelReason(): string {
  const c = noDefaultContext?.();
  if (c?.localNotHere !== undefined) return c.localNotHere;
  return c !== undefined && onlyWeakFamilies(c.catalog, c.present) ? NO_RECOMMENDED_DEFAULT_REASON : NO_DEFAULT_MODEL_REASON;
}

/** The refusal's code, on the `agent_error` and the driver's typed refusal. */
export const NO_DEFAULT_MODEL_CODE = "no_default_model";
