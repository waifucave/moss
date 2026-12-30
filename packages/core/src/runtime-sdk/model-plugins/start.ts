// The daemon's one call for the model plugins (A-M2): given lane B's plugin registry and plugin host, it adds the
// model plugins' `net.fetch` and `secrets.get` to B's API router as handlers (`addApiHandlers`, never a router of
// its own: #302's review B1), loads every model plugin (`ModelPlugins`), and installs it, so every embedded session
// and the core's catalog readers run on the plugins, merged with the SDK's compiled catalog (`mergeWithCompiled`).
// `stop` takes the handlers away and puts the SDK's compiled catalog back; a first load that fails rolls back the
// same way (S5). Owner: lane A.
//
// A host without `addApiHandlers` can't carry a code plugin's keyed fetch: no code adapter is served then, and every
// code provider stays on the compiled path.
import { sayStartSummary } from "../../loop-watch";
import type { PluginHost } from "../../contracts/plugin-host";
import type { ApiHandlers } from "../../plugin-host/api/router";
import type { PluginRecord, PluginRegistry } from "../../contracts/plugin-registry";
import { ContractError } from "../../contracts/common";
import type { SecretStore as ContractSecretStore } from "../../contracts/secret-store";
import type { PluginSecrets } from "../../plugin-host/daemon-host";
import type { SecretStore as DaemonSecretStore } from "../../auth/secret-store";
import type { ProviderRefresher } from "../host-credentials";
import { installedModelPlugins, installModelPlugins, modelCatalogMaybeChanged } from "./index";
import { keychainModelPluginCredentials } from "./keychain-tokens";
import { modelPluginApiHandlers, secretStoreCredentials, type ModelPluginApiOptions } from "./plugin-api";
import { withSettingHosts } from "./setting-hosts";
import { ModelPlugins, ModelPluginsStopped, type ModelPluginsOptions } from "./service";
import type { StartLine } from "../../plugin-host/start-line";
import { registryMacKey } from "../../registry/open";
import type { OAuthRenewal } from "./oauth-renewal";

export interface StartModelPluginsOptions {
  settings?: ModelPluginsOptions["settings"];
  connectionSwitched?: ModelPluginsOptions["connectionSwitched"];
  /** The line plugins start in by themselves (`plugin-host/start-line.ts`): the adapters are asked in it. */
  starts?: Pick<StartLine, "run">;
  registry: PluginRegistry;
  host: PluginHost;
  /** The MOSS home (the catalog file goes in `<home>/run/models/`). */
  home: string;
  /** The daemon's own secret store: the provider keychain slots. */
  secrets: DaemonSecretStore;
  /** Per slot account, its renewal (`daemon.ts`'s `credentialRefreshers`). */
  refreshers?: Readonly<Record<string, ProviderRefresher>>;
  /** A plugin's own items (lane C's store, through the plugin host's `pluginSecrets`), for the plugins that aren't
   *  bundled: by plugin and name only. */
  pluginSecrets?: PluginSecrets;
  log?: (line: string) => void;
  /** B's `DaemonPluginHost.addApiHandlers`: adds the model plugins' two calls behind B's gate; returns their removal.
   *  Absent (a host without it): no code adapter is served, and code providers stay on the compiled path. */
  addApiHandlers?: (handlers: ApiHandlers) => () => void;
  /** The platform fetch under the keyed fetch (a test seam). */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The connection under the plugins' sockets (a test seam: one that stands in for the network stands in for them too). */
  socketConnect?: ModelPluginApiOptions["socketConnect"];
  /** A `network:public` fetch's audit sink and the user's dangerous-domain additions (public-fetch.ts). */
  audit?: (line: Record<string, unknown>) => void;
  dangerousAdded?: () => readonly string[];
  /** Renews a third party's oauth-pkce sign-ins (`oauth-renewal.ts`): its keyed fetch's token source for such an entry
   *  renews near expiry and after a 401. Absent: the stored token as it is. */
  oauth?: OAuthRenewal;
  /** The origin the USER set for a plugin's provider (`user-endpoint.ts`), read at each call: its fetch reaches that
   *  origin alone. The daemon passes the same function to the plugin host's gate. */
  userEndpoint?: (pluginId: string) => string | undefined;
  /** Serve the code plugins' adapters through the plugin host: on by default, wherever the host takes the model
   *  plugins' handlers (`addApiHandlers`). A plugin's `net.fetch` crosses a real plugin host with its whole RequestInit
   *  and a real Response (plugin-host/fetch-wire.ts), so each code provider's turns run on its plugin's adapter,
   *  proven over a real host with a fake provider wire (plugin-host/tests/code-adapters-host.test.ts). `false` keeps
   *  every code provider on this build's own compiled adapter (`mergeWithCompiled`). */
  serveCodeAdapters?: boolean;
  /** How long the start waits for the code adapters' answers before installing the catalog it has. Default
   *  `SETTLE_GRACE_MS`. */
  settleGraceMs?: number;
  /** This computer's waifucave account tokens, read at each call (`net.fetch` with `auth: "waifucave"`). */
  accountTokens?: ModelPluginApiOptions["accountTokens"];
  accountUse?: ModelPluginApiOptions["accountUse"];
  /** Where the account token may go, when not production's waifucave.com hosts (a development profile's emulators). */
  waifucaveTarget?: ModelPluginApiOptions["waifucaveTarget"];
  /** The secret store that holds the registry's signing key: the catalog build kept across starts is signed with it
   *  (`kept-catalog.ts`). Absent: nothing is kept across starts. */
  signingSecrets?: ContractSecretStore;
  /** True once the engine is stopping or gone, whether or not this start has returned its `stop` yet: the catalog build then
   *  reads, publishes and writes nothing more (`ModelPluginsOptions.stopping`). */
  stopping?: () => boolean;
  /** Aborted when the engine stops while this start is still under way: the start gives up at once (its build's callers
   *  are told), however long a code adapter takes to answer. */
  signal?: AbortSignal;
}

export interface StartedModelPlugins {
  plugins: ModelPlugins;
  /** Every code adapter of the first build has answered (or been left out), and the `up` line is logged. */
  settled: Promise<void>;
  stop(): void;
}

/** How long a start waits for the code adapters' answers before the catalog it already has is the sessions'. */
export const SETTLE_GRACE_MS = 1_500;

/** The plugin items `secretStoreCredentials` reads, through `PluginSecrets`: a plugin's own, by its id (the router's,
 *  never the call's) and name; any other owner is refused. */
function ownItemsStore(secrets: PluginSecrets): Pick<ContractSecretStore, "get"> {
  return {
    get: (ref) => ref.owner.kind === "plugin"
      ? secrets.forPlugin(ref.owner.pluginId).get(ref.name)
      : Promise.reject(new ContractError("refused", "a model plugin reads its own items only")),
  };
}

/** A third party's own items, with its oauth-pkce entries' tokens renewed (`oauth-renewal.ts`). */
function withOAuthRenewal(base: ReturnType<typeof secretStoreCredentials>, oauth: OAuthRenewal | undefined): ReturnType<typeof secretStoreCredentials> {
  if (oauth === undefined) return base;
  return { ...base, tokens: (pluginId, name) => (oauth.handles(pluginId, name) ? oauth.tokens(pluginId, name) : base.tokens(pluginId, name)) };
}

export async function startModelPlugins(opts: StartModelPluginsOptions): Promise<StartedModelPlugins> {
  const credentials = keychainModelPluginCredentials({
    registry: opts.registry,
    secrets: opts.secrets,
    ...(opts.refreshers !== undefined ? { refreshers: opts.refreshers } : {}),
    ...(opts.pluginSecrets !== undefined ? { fallback: withOAuthRenewal(secretStoreCredentials(ownItemsStore(opts.pluginSecrets)), opts.oauth) } : {}),
    ...(opts.log !== undefined ? { log: opts.log } : {}),
  });
  await credentials.prime();
  const settings = opts.settings;
  const removeHandlers = opts.addApiHandlers?.(modelPluginApiHandlers({
    registry: opts.registry, tokens: credentials.tokens, secret: credentials.secret, ...(opts.fetch !== undefined ? { fetch: opts.fetch } : {}),
    ...(opts.socketConnect !== undefined ? { socketConnect: opts.socketConnect } : {}),
    ...(opts.audit !== undefined ? { audit: opts.audit } : {}), ...(opts.dangerousAdded !== undefined ? { dangerousAdded: opts.dangerousAdded } : {}),
    ...(opts.log !== undefined ? { log: opts.log } : {}),
    ...(opts.userEndpoint !== undefined ? { userEndpoint: opts.userEndpoint } : {}),
    ...(settings !== undefined ? { settingHosts: (record: PluginRecord) => withSettingHosts(record, (id) => settings.valuesOf(id).account) } : {}),
    ...(opts.accountTokens !== undefined ? { accountTokens: opts.accountTokens } : {}),
    ...(opts.accountUse !== undefined ? { accountUse: opts.accountUse } : {}),
    ...(opts.waifucaveTarget !== undefined ? { waifucaveTarget: opts.waifucaveTarget } : {}),
  }));
  const serve = removeHandlers !== undefined && opts.serveCodeAdapters !== false;
  let keptCatalogKey: Uint8Array | undefined;
  if (opts.signingSecrets !== undefined) {
    try {
      keptCatalogKey = await registryMacKey(opts.signingSecrets);
    } catch (err) {
      opts.log?.(`[model-plugins] the registry's key couldn't be read (${err instanceof Error ? err.name : typeof err}); the catalog build is not kept across starts`);
    }
  }
  if (!serve) opts.log?.(`[model-plugins] code providers stay on the compiled path (${removeHandlers === undefined ? "the plugin host takes no model plugin handlers" : "serving their plugins' adapters is off"})`);
  const plugins = new ModelPlugins({
    registry: opts.registry,
    host: opts.host,
    home: opts.home,
    ...(opts.settings ? { settings: opts.settings } : {}),
    connectionFor: (pluginId, connection) => credentials.connectionFor(pluginId, connection),
    // Once installed, a rebuild that moves what the sessions are given tells them (the sessions reopen on it).
    ...(opts.connectionSwitched !== undefined ? { connectionSwitched: opts.connectionSwitched } : {}),
    changed: () => { if (installedModelPlugins() === plugins) modelCatalogMaybeChanged(); },
    ...(serve ? {} : { serveCodeAdapters: false }),
    // The engine's catalog build that has to read its files in full reads them off the event loop.
    readOffLoop: true,
    ...(opts.starts !== undefined ? { starts: opts.starts } : {}),
    ...(opts.stopping !== undefined ? { stopping: opts.stopping } : {}),
    ...(keptCatalogKey !== undefined ? { keptCatalogKey } : {}),
    ...(opts.log !== undefined ? { log: opts.log } : {}),
  });
  // The catalog is up as soon as it is published (`ModelPlugins.whenPublished`: before any code adapter has answered, a
  // remembered answer serving it meanwhile); answers that come within `settleGraceMs` are waited for, so a quick start
  // publishes once. A first load that fails before then rolls back (S5); one that fails later leaves the catalog
  // published, logged.
  // The engine stopping meanwhile stops this service: its build gives up and `settled` is rejected, whatever is still asked.
  const onAbort = (): void => plugins.stop();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  if (opts.signal?.aborted === true) plugins.stop();
  const settled = plugins.start();
  try {
    await Promise.race([plugins.whenPublished(), settled]);
    await Promise.race([settled, new Promise<void>((resolve) => {
      const t = setTimeout(resolve, opts.settleGraceMs ?? SETTLE_GRACE_MS);
      (t as { unref?: () => void }).unref?.();
    })]);
  } catch (err) {
    // S5: a failed first load leaves nothing behind: no watch, no handlers, the compiled catalog.
    plugins.stop();
    removeHandlers?.();
    throw err;
  }
  installModelPlugins(plugins);
  // The time from the engine's start (this process's) to the catalog being up, with what is still being asked.
  const first = plugins.snapshot;
  const describing = first?.describing ?? [];
  opts.log?.(`[model-plugins] catalog ready ${Math.round(performance.now())} ms after the engine's start: ${first?.served.size ?? 0} code adapter(s) served${describing.length > 0 ? `, ${describing.length} still describing (${[...describing].sort().join(", ")})` : ""}`);
  sayStartSummary();
  let stopped = false;
  // One line once every code adapter has answered (the acceptance run waits for it before a turn that must run on a
  // plugin's adapter).
  const done = settled.then(
    (snap) => {
      if (stopped) return;
      sayStartSummary();
      const served = [...snap.served.keys()].sort();
      opts.log?.(`[model-plugins] up: ${plugins.active ? "the plugins' catalog" : "the compiled catalog"}, ${served.length} code adapter(s) served${served.length > 0 ? ` (${served.join(", ")})` : ""}`);
    },
    (err: unknown) => { if (!stopped && !(err instanceof ModelPluginsStopped)) opts.log?.(`[model-plugins] the code adapters' answers failed (${err instanceof Error ? err.message : String(err)}); the catalog published stays`); },
  );
  return {
    plugins,
    settled: done,
    stop() {
      if (stopped) return;
      stopped = true;
      installModelPlugins(undefined);
      plugins.stop();
      removeHandlers?.();
    },
  };
}
