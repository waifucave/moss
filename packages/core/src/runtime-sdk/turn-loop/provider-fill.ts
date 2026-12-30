// The bots' provider fill (`BotDriverDeps.provider`): which provider a bot's model runs on and how its credentials reach
// the runtime, the way a code or chat session's are (session-driver.ts), from the user's settings. Owner: lane A.
//
// From the bot's model tag (`<provider>/<model>`), only the model's own keys (`PROVIDER_FILL_KEYS`, through the guarded
// `fillProvider`, which refuses anything else):
// - `model`: the bare model id, as a session's (`splitTag`);
// - `provider`: the tag's provider and its Keychain locator (`providerFor`), with the user's own endpoint for that
//   provider when the settings name one (`providerBaseUrlFor`, a self-hosted or proxied endpoint);
// - `onCredentialResolve`: the daemon's one credential broker (shared with the sessions, so a renewal is one grant),
//   allowed the bot's provider's item and the catalog slots a cross-provider subagent may resolve. Narrower than a
//   session's: only the bot's own model's provider and the providers the user approved for this bot (lane D's consent
//   grants, `bots/provider-consent.ts`), each only when the settings permit it and a credential is stored (the
//   controller's ruling on #350: a bot with no model runs on the user's default, which is then its own model, so the
//   default's provider needs no place of its own). Every other key the user holds stays out of the bot's reach,
//   whatever the bot later asks. The driver reopens the runtime when the bot's model changes, so the list follows it;
// - `modelProviders`: the computer's model plugins, when they're installed (A-M2), with only the code adapters of the
//   providers the bot is allowed (the same two).
// A `winter-test/*` model never reaches it (`fillProvider` skips it), and a provider with no stored credential still
// gets a selection without one: the runtime then refuses with its own provider error.

import type { Options } from "@waifucave/clover-agent-sdk";
import type { SecretStore } from "../../auth/secret-store";
import { ContractError } from "../../contracts/common";
import type { BotSessionContext } from "../../bots/service";
import { permittedProviders, providerBaseUrlFor, type Settings } from "../../settings";
import { sessionCredentialAllowlist, type HostCredentialBroker } from "../host-credentials";
import { credentialPresenceFrom } from "../keychain";
import { runtimeModelId } from "../model-tag";
import { tenantRoute } from "../model-plugins/tenant";
import { installedModelPlugins } from "../model-plugins";
import type { ModelPlugins } from "../model-plugins/service";
import { providerFor } from "../provider-selection";
import { activeCatalog } from "../model-plugins/catalog-source";
import { localAddress, localModelGone, LOCAL_PROVIDER_ID, localModel } from "../../local-model/address";
import { isLocalServerProvider } from "../model-plugins/local-servers";
import { providerGrantKey } from "../../bots/provider-consent";
import type { SessionGrants } from "../../sessions/grants";

export interface BotProviderFillDeps {
  /** The MOSS home (`providerFor`'s Keychain locator). */
  home: string;
  /** The daemon's one credential broker, the sessions' too (`createHostCredentialBroker`). */
  broker: HostCredentialBroker;
  /** The daemon's secret store: which providers have a credential stored. */
  secrets: SecretStore;
  /** The user's settings, read at each fill (a provider's own endpoint). */
  settings?(): Settings | null | undefined;
  /** The computer's model plugins; the installed ones when left out (`installedModelPlugins`). */
  modelPlugins?(): ModelPlugins | undefined;
  /** Whether the user approved `provider` for this bot (lane D's consent grant, in the bot's main conversation). Left
   *  out: none is, and the bot reaches only its own model's provider. */
  approved?(ctx: Pick<BotSessionContext, "botId" | "sessionId">, provider: string): boolean;
}

/** `BotDriverDeps.provider` over the daemon's broker and the user's settings. Without a session (an in-process
 *  agent's `EmbeddedSessionDeps.provider`), the model plugins are asked for no session in particular. */
export function botProviderFill(deps: BotProviderFillDeps): (model: string, options: Options, ctx?: Pick<BotSessionContext, "botId" | "sessionId">) => Promise<void> {
  return async (model, options, ctx) => {
    const selection = providerFor(model, deps.home);
    if (selection === undefined) return;
    options.model = runtimeModelId(model);
    // The model MOSS runs itself: every session reaches the one engine through its door, on this computer.
    const own = selection.providerId === LOCAL_PROVIDER_ID ? localModel() : undefined;
    if (selection.providerId === LOCAL_PROVIDER_ID && own === undefined) throw new ContractError("not_installed", localModelGone());
    const baseUrl = (own === undefined ? undefined : localAddress(ctx?.sessionId)) ?? providerBaseUrlFor(deps.settings?.(), selection.providerId);
    // Which address this runtime is opened with, its origin alone: a turn that then gets no answer says why (`failureDiagnostic`), not where it asked.
    if (baseUrl !== undefined && URL.canParse(baseUrl)) console.error(`runtime-sdk: session ${ctx?.sessionId ?? "(a bot's)"}: ${selection.providerId} is asked at ${new URL(baseUrl).origin}`);
    // An endpoint of the user's own may serve models the catalog doesn't list (a local server's own names), as
    // `bot.setUserLayer` accepts them: the runtime takes an unlisted id there (only for a provider whose catalog isn't
    // authoritative).
    // A local server's own model names likewise (2026-11-24: its live models are the ones listed, `local-servers.ts`).
    const local = isLocalServerProvider(activeCatalog(), selection.providerId);
    const plugins = (deps.modelPlugins ?? installedModelPlugins)();
    const tenant = tenantRoute(selection.providerId, options.model, plugins?.snapshot?.tenants?.[selection.providerId]);
    if (tenant && baseUrl === undefined) {
      options.model = tenant.model;
      options.provider = { ...selection, connection: tenant.connection, allowUnlisted: tenant.allowUnlisted };
    } else options.provider = baseUrl === undefined
      ? (local || selection.providerId === "siliconflow-cn" ? { ...selection, allowUnlisted: true } : selection)
      : { ...selection, connection: { baseUrl, endpointOrigin: "user", local: true }, allowUnlisted: true };
    // The catalog slots a subagent may resolve: the bot's own model's provider and the ones approved for this bot, each
    // permitted and credentialed now (review r1 (h)).
    const permitted = new Set(permittedProviders().map((p) => p.providerId));
    const credentials = await credentialPresenceFrom(deps.secrets);
    // Fixed for this runtime session: it's computed when the session opens (a model switch reopens it, the driver's
    // `#modelChanged`), so an approval taken back reaches the bot only when its session reopens; a future revoke that
    // must bite at once has to reopen the session.
    const allowed = (id: string): boolean => id === selection.providerId || (ctx !== undefined && deps.approved?.(ctx, id) === true);
    const slotProviders = new Set(Object.entries(credentials.byProvider).filter(([id, kind]) => kind !== undefined && permitted.has(id) && allowed(id)).map(([id]) => id));
    // No MCP sign-ins: a bot's MCP servers are the core's own and its plugins' tools, served in process.
    options.onCredentialResolve = deps.broker.resolverFor(sessionCredentialAllowlist(options, {}, slotProviders));
    // The model plugins' code adapters too: only those of the providers the bot is allowed.
    // A provider the user pointed at an endpoint of their own is served by its plugin too, whose fetch reaches that
    // origin alone (model-plugins/user-endpoint.ts).
    const modelProviders = plugins?.sessionOption({ caller: { kind: "core" }, ...(ctx === undefined ? {} : { session: ctx.sessionId }), providers: allowed });
    // The local model's session has a catalog of that one model: the SDK's own names none.
    if (own !== undefined) options.modelProviders = { catalog: own.file };
    else if (modelProviders !== undefined) options.modelProviders = modelProviders;
  };
}

/** `BotProviderFillDeps.approved` over the bots' side: the user's yes on the consent card for this provider, kept in
 *  the bot's MAIN conversation (`SessionGrants`, `bots/provider-consent.ts`). A grant in any other session (another
 *  bot's, a side thread's own) counts for nothing, a held no is no grant, and without the side or its grants nothing is
 *  approved. */
export function botApprovalsFrom(side: () => { grants?: Pick<SessionGrants, "has">; bots: { mainSession(botId: string): string } } | undefined): NonNullable<BotProviderFillDeps["approved"]> {
  return (ctx, provider) => {
    const s = side();
    if (s?.grants === undefined) return false;
    try {
      return s.grants.has(s.bots.mainSession(ctx.botId), providerGrantKey(provider));
    } catch {
      return false;
    }
  };
}
