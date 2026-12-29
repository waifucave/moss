// `plugin.auth.list`, `plugin.auth.signIn` and `plugin.auth.signOut` (protocol plugins area, owner A): a plugin's
// sign-ins for Settings and the welcome guide (§3.3, §5.1), and the `plugin_auth_changed` event. Owner: lane A.
//
// A plugin's sign-ins are its `auth` entries, numbered in one list: each `models` entry's, in order, then the
// manifest's own `auth` (the welcome guide numbers the models' the same way). Where each one's key or token lives:
//
// * a bundled model plugin (`moss/model-<provider>`): its provider's keychain slot (`modelPluginSlotFor`), the one
//   the model plugins read (`keychain-tokens.ts`) and the providers' older doors wrote, so a key stored before the
//   plugins existed shows as signed in;
// * any other plugin: its own item in the secret store, `{ owner: plugin, name: <the entry's secret> }`, the one
//   `secretStoreCredentials` serves its keyed fetch from.
//
// The methods:
//
// * `api-key`: the key is checked (`credentialValueRefusal`: trimmed, printable ASCII, a size cap) and stored. It is
//   never logged, echoed or put in an error.
// * `oauth-pkce`: the core runs the sign-in (`runLoginFlow`, a loopback redirect), answers with the URL to open, and
//   finishes on the redirect in the background; `plugin_auth_changed` says how it ended. A bundled plugin's tokens
//   land in its slot as an OAuth record (Codex's refresher renews them); another plugin's access token is its secret.
// * `custom`: the plugin's handler is asked which flow to run; today a handler can only name a core flow
//   (`{ flow: "core", id }`, `moss/model-xai-oauth`'s), which runs as `core` below.
// * `core`: the core's own flows. `xai-device` (xAI's device grant, `startXaiLogin`) answers with the verification URL
//   and lands its token in the slot; the Console flows are refused here (their own doors, `provider.login`). `moss-account`
//   (`account-use.ts`) turns a provider on that is reached with the person's MOSS account: nothing is typed or opened, and it
//   waits (`refreshing`) for the account's own sign-in (`account.signIn`) where there is none yet.
//
//   `google-cloud-key`: Claude on Google Cloud takes over the key saved for Gemini there, with one press. That entry is listed only while there is such a
//   key and none of its own.
//
// * a plugin's remote MCP servers (`connectors`, `agent/mcp/connector-sign-in.ts`): one that asked for an OAuth sign-in, or has
//   one, is listed after the others as an `oauth-pkce` sign-in. Its tokens are the MCP sign-ins' own, not the plugin's secret.
//
// One sign-in per entry runs at a time (`busy`). Signing out deletes the entry's secret (for Codex, every name its
// older doors used).
import type { CardOpener } from "../devices/rpc";
import { verbs } from "../approvals/verbs";
import { PLUGINS_METHODS, type PluginAuthView } from "@waifucave/moss-protocol";
import { startXaiLogin, type CredentialStatus, type CredentialStore } from "@waifucave/clover-provider-runtime";
import { clearCredentialMaterial, readCredentialMaterial, writeCredentialMaterial } from "../auth/credential-material";
import { chatModels, isLocalServerProvider, localServers } from "./model-plugins/local-servers";
import type { SecretStore as DaemonSecretStore } from "../auth/secret-store";
import { ContractError } from "../contracts/common";
import { LOCAL_PROVIDER_ID, localModel } from "../local-model/address";
import type { PluginHost } from "../contracts/plugin-host";
import type { PluginRecord, PluginRegistry } from "../contracts/plugin-registry";
import type { SecretStore as ContractSecretStore } from "../contracts/secret-store";
import { runLoginFlow, type ExchangeOptions, type OAuthTokens } from "../providers/pkce";
import { pluginTokenFetch } from "./model-plugins/plugin-api";
import { TOKEN_TIMEOUT_MS } from "./model-plugins/oauth-renewal";
import { credentialStoreOverSecretStore } from "../providers/credential-store";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { credentialValueRefusal, removeCredential } from "./credentials";
import { ACCOUNT_USE, accountUseOn, isAccountFlow, usesAccount } from "./account-use";
import { bundledModelProviderOf, modelPluginSlotFor } from "./model-plugins/keychain-tokens";
import { CLAUDE_ON_GOOGLE, GEMINI_ON_GOOGLE, googleKeyToKeep, keyFromGemini, SAVED_KEY_FLOW, SAVED_KEY_HANDLER, SAVED_KEY_NAME } from "./model-plugins/google-cloud";
import { NO_KEY_ORIGINS, type KeyItemId, type KeyOrigins } from "../sync/key-origin";
import { installedModelPlugins } from "./model-plugins";
import { activeCatalog } from "./model-plugins/catalog-source";
import { MOSS_CREDENTIAL_INVENTORY } from "./keychain";
import { onCardYes, type CardYesOutput } from "../plugin-host/card-yes";
import type { OAuthRenewal } from "./model-plugins/oauth-renewal";
import type { ConnectorSignIns } from "../agent/mcp/connector-sign-in";
import { nameInLine, titleWithName } from "../approvals/title-name";
import { namedHere } from "../links/away";

/** One `auth` entry as a manifest has it (the plugin SDK's `AuthSchema`), and the provider of the `models` entry it
 *  belongs to. */
export type AuthEntry =
  | { method: "api-key"; secret: string }
  | { method: "oauth-pkce"; authorizeUrl: string; tokenUrl: string; clientId: string; scopes?: string[]; secret: string }
  | { method: "custom"; handler: string }
  | { method: "core"; flow: string };

interface NumberedEntry {
  index: number;
  entry: AuthEntry;
  /** The `models` entry's provider, for an entry of one. */
  provider?: string;
  /** A cloud computer provider's own sign-in (`computerProviders`): it covers no model provider, so it is never a model
   *  sign-in (it must not make a plugin that ships both look signed in, or keyless, for its models). */
  computer?: true;
}

/** The providers a key covers: its `models` entry's own, or, for one of the manifest's own sign-ins, every provider the
 *  plugin's `models` entries name. */
function coveredBy(record: Pick<PluginRecord, "manifest">, n: NumberedEntry): string[] {
  if (n.computer) return [];
  if (n.provider !== undefined) return [n.provider];
  const models = (record.manifest as { contributes?: { models?: { provider?: unknown }[] } } | undefined)?.contributes?.models ?? [];
  return [...new Set(models.map((m) => m.provider).filter((p): p is string => typeof p === "string" && p !== ""))];
}

/** Whether a plugin's sign-in of that number covers a model provider. */
export function modelsCovered(record: Pick<PluginRecord, "manifest">, index: number): boolean {
  const n = authEntriesOf(record)[index];
  return n !== undefined && coveredBy(record, n).length > 0;
}

/** An error's class for a reason the user sees (`TypeError`, `Error`): never its message, which could carry a
 *  provider's text or a token. */
function errorClass(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : "Error";
}

/** A server's name in words: `google-calendar` is "Google Calendar". */
const serverWords = (server: string): string => server.replace(/[-_]+/g, " ").trim().replace(/(^| )\p{Ll}/gu, (c) => c.toUpperCase()).slice(0, 80) || server.slice(0, 80);

/** A plugin's sign-ins, numbered: each `models` entry's `auth`, then the manifest's own, then each cloud computer
 *  provider's (`computerProviders`, spec §9.2; last so the numbers of the others stay) (32 at most). */
export function authEntriesOf(record: Pick<PluginRecord, "manifest">): NumberedEntry[] {
  const manifest = record.manifest as { contributes?: { models?: { provider?: string; auth?: AuthEntry[] }[]; computerProviders?: { auth?: AuthEntry[] }[] }; auth?: AuthEntry[] } | undefined;
  const out: NumberedEntry[] = [];
  for (const m of manifest?.contributes?.models ?? []) {
    for (const entry of m.auth ?? []) out.push({ index: out.length, entry, ...(m.provider !== undefined ? { provider: m.provider } : {}) });
  }
  for (const entry of manifest?.auth ?? []) out.push({ index: out.length, entry });
  for (const p of manifest?.contributes?.computerProviders ?? []) for (const entry of p.auth ?? []) out.push({ index: out.length, entry, computer: true });
  return out.slice(0, 32);
}

/** What an OAuth sign-in needs to run: the authorize URL handed back once it is known, and the tokens at the end. */
export interface OAuthRun {
  /** Resolves with the URL to open; rejects when the flow can't start. */
  authorizeUrl: Promise<string>;
  tokens: Promise<OAuthTokens>;
}

export interface PluginAuthDeps {
  registry: Pick<PluginRegistry, "get">;
  /** The plugin host, for a `custom` entry's handler. */
  host?: Pick<PluginHost, "invoke">;
  /** The daemon's own secret store: the providers' keychain slots. */
  secrets: DaemonSecretStore;
  /** The contract store: other plugins' own secrets. */
  pluginSecrets: Pick<ContractSecretStore, "get" | "set" | "delete">;
  /** After a sign-in or out: the event, to the app and the CLI, and what the daemon refreshes (awaited, so the sign-in's
   *  call returns once the bots see it). */
  changed?(id: string, auth: PluginAuthView): Promise<void> | void;
  /** After a provider slot's key changed (a bundled plugin's): what the daemon refreshes. */
  credentialChanged?(provider: string): Promise<void> | void;
  /** After the person signed out (an explicit removal): the providers the sign-in covered. */
  signedOut?(providers: readonly string[]): Promise<void> | void;
  /** The model plugins' providers and the plugin serving each (the installed model plugins by default). */
  modelProviders?(): Iterable<{ provider: string; pluginId: string }>;
  /** Test seams: the OAuth flow (production: `runLoginFlow` on Codex's loopback port), xAI's device grant, the clock. */
  oauth?(entry: Extract<AuthEntry, { method: "oauth-pkce" }>): OAuthRun;
  /** Keeps and drops what renews a third party's oauth-pkce sign-in (`model-plugins/oauth-renewal.ts`), and says why
   *  one ended when a renewal was refused. */
  oauthRenewal?: Pick<OAuthRenewal, "remember" | "forget" | "refusedReason">;
  /** Where each synced key came from and which computer renews it (the keys stream); default: nothing came from elsewhere. */
  origins?: KeyOrigins;
  xaiDevice?(store: CredentialStore, onUrl: (url: string) => void): Promise<unknown>;
  /** The sign-ins of the plugins' remote MCP servers, and the servers of one, in its manifest's order. */
  connectors?: { servers(pluginId: string): string[]; signIns: Pick<ConnectorSignIns, "view" | "signIn" | "signOut"> };
  /** The person's MOSS account here; undefined while the engine hasn't read it yet (its start still going). */
  account?(): Promise<{ signedIn: boolean; name?: string } | undefined>;
  /** A test's: how long a turned-on provider waits for that sign-in. */
  accountWaitMs?: number;
  now?(): number;
  log?(line: string): void;
}

/** The loopback port the OAuth redirect comes back to: Codex's registered one (codex-rs parity). */
export const OAUTH_CALLBACK_PORT = 1455;

function defaultOAuth(entry: Extract<AuthEntry, { method: "oauth-pkce" }>, exchange?: ExchangeOptions): OAuthRun {
  let resolveUrl!: (url: string) => void;
  let rejectUrl!: (err: Error) => void;
  const authorizeUrl = new Promise<string>((res, rej) => { resolveUrl = res; rejectUrl = rej; });
  const tokens = runLoginFlow({
    clientId: entry.clientId, authorizeUrl: entry.authorizeUrl, tokenUrl: entry.tokenUrl, callbackPort: OAUTH_CALLBACK_PORT,
    scope: (entry.scopes ?? []).join(" "),
    ...(exchange !== undefined ? { exchange } : {}),
    // The core opens nothing itself: the app opens the URL it is handed.
    openBrowser: async (url) => { resolveUrl(url); },
  });
  tokens.catch((err: unknown) => rejectUrl(err instanceof Error ? err : new Error(String(err))));
  return { authorizeUrl, tokens };
}

/** The URL a device-flow status line carries (xAI's verification link, with the code in it when it is complete). */
function urlIn(lines: readonly string[] | undefined): string | undefined {
  for (const line of lines ?? []) {
    const m = /https:\/\/\S+/.exec(line);
    if (m !== null) return m[0].replace(/[).,]+$/, "");
  }
  return undefined;
}

/** A credential store that lands every write in one slot (xAI's login names its record by account; the model plugin
 *  reads its provider's slot). */
function storeIntoSlot(secrets: DaemonSecretStore, account: string): CredentialStore {
  const inner = credentialStoreOverSecretStore(secrets);
  const slot = { kind: "keychain" as const, account };
  return {
    get: () => inner.get(slot),
    set: (_ref, material) => inner.set(slot, material),
    delete: () => inner.delete(slot),
  } as CredentialStore;
}

export interface PluginAuth {
  list(id: string): Promise<PluginAuthView[]>;
  /** What the key sync says of each of a plugin's sign-ins now (where it came from, who renews it, which version it is), as a text to
   *  compare, by its index. From memory: it reads no store. */
  originsOf(id: string): Map<number, string>;
  /** The providers a third party's model plugin serves that are signed in through it (its own secret), or that take no
   *  sign-in at all (a local model): what `models.list`'s `signedIn` adds to the providers' keychain slots. A bundled
   *  plugin's provider is its slot's, so it is never here. */
  signedInProviders(): Promise<Set<string>>;
  /** The providers reached with the person's MOSS account that they turned on, while it is signed in (`account-use.ts`); in `signedInProviders` too. */
  accountProvidersOn(): Promise<Set<string>>;
  /** The person signed in to their MOSS account here or out of it: what is reached with it is had again, or no longer. */
  accountChanged(): Promise<void>;
  /** The bundled model plugins' providers that take no key at all (a local model server: no sign-in of its own and no
   *  credential slot), less those the engine's prober asked and found silent (2026-11-24, `local-servers.ts`; its last
   *  answer, never a new ask). Usable with nothing stored, so a default model on one is had; never an "added" provider
   *  (an answering one is added, by `setup-state.ts`). */
  keylessProviders(): Set<string>;
  /** Bundled REMOTE providers nobody can add: no key entry, no credential slot, and not a local server (uncloseai, whose
   *  keyless beta closed). A default named on one is no default (`default-model.ts`). */
  unsignableProviders(): Set<string>;
  /** Whether the model plugins have started, so `signedInProviders` and `keylessProviders` answer for all of them. */
  modelPluginsReady(): boolean;
  /** A plugin that serves a local server (2026-11-24): whether it answers now and how many models it lists, from the
   *  engine's prober (asked here, on demand, cached 30 s); undefined for any other plugin or with no prober. */
  localStatus?(id: string): Promise<{ running: boolean; models: number } | undefined>;
  signIn(id: string, index: number, key?: string): Promise<{ state: PluginAuthView["state"]; authorizeUrl?: string }>;
  signOut(id: string, index: number): Promise<void>;
  /** Tells the app and the CLI each of a plugin's sign-ins as it stands now (a renewal signed it out). */
  announceAll(id: string): Promise<void>;
  /** The same for one of its remote MCP servers' sign-in. */
  announceConnector(id: string, server: string): Promise<void>;
}

export function createPluginAuth(deps: PluginAuthDeps): PluginAuth {
  const now = deps.now ?? Date.now;
  const running = new Map<string, "refreshing" | { failed: string }>();
  /** The page a browser sign-in that is going on opened, until it ends: a person who closed it and presses Sign in again gets it back. */
  const pages = new Map<string, string>();
  const record = (id: string): PluginRecord => {
    const r = deps.registry.get(id);
    if (r === undefined) throw new ContractError("not_found", `no plugin ${id}`);
    return r;
  };
  const numbered = (id: string, index: number): { r: PluginRecord; n: NumberedEntry; provider: string | undefined; covers: string[] } => {
    const r = record(id);
    const n = authEntriesOf(r).find((e) => e.index === index);
    if (n === undefined) throw new ContractError("not_found", `${id} has no sign-in ${index}`);
    // Only a bundled model plugin's own `models` entries map to a provider's slot.
    const bundled = bundledModelProviderOf(r);
    const provider = bundled !== undefined && n.provider === bundled ? bundled : undefined;
    return { r, n, provider, covers: provider !== undefined ? [provider] : coveredBy(r, n) };
  };
  const secretName = (entry: AuthEntry): string | undefined =>
    entry.method === "api-key" || entry.method === "oauth-pkce" ? entry.secret : entry.method === "custom" ? entry.handler : isAccountFlow(entry) ? ACCOUNT_USE : undefined;

  const origins = deps.origins ?? NO_KEY_ORIGINS;
  // The item a sign-in fills: a bundled model plugin's provider slot, or the plugin's own secret.
  const itemOf = (id: string, n: NumberedEntry, provider: string | undefined): KeyItemId | undefined => {
    const name = secretName(n.entry);
    return provider !== undefined && !isAccountFlow(n.entry) ? { store: "named", name: modelPluginSlotFor(provider).account } : name !== undefined ? { store: "plugin", pluginId: id, name } : undefined;
  };
  const originOf = (item: KeyItemId | undefined, n: NumberedEntry) => ({
    from: item !== undefined ? origins.fromOf(item) : undefined,
    renewsOn: item !== undefined && n.entry.method === "oauth-pkce" ? origins.renewsOn(item) : undefined,
  });
  const view = async (id: string, n: NumberedEntry, provider: string | undefined): Promise<PluginAuthView> => {
    const name = secretName(n.entry);
    const { from, renewsOn } = originOf(itemOf(id, n, provider), n);
    const base = { index: n.index, method: n.entry.method, ...(name !== undefined ? { secret: name.slice(0, 64) } : {}), ...(from !== undefined ? { from } : {}), ...(renewsOn !== undefined ? { renewsOn } : {}) };
    const run = running.get(`${id}#${n.index}`);
    if (run === "refreshing") return { ...base, state: "refreshing" };
    if (isAccountFlow(n.entry)) {
      const who = await deps.account?.();
      // Named whether it is on or not: without a name, the person signs in to their account first.
      const as = who?.signedIn === true ? { account: (who.name ?? "Your MOSS account").slice(0, 320) } : {};
      if (!(await accountUseOn(deps.pluginSecrets, id))) return run === undefined ? { ...base, ...as, state: "signed-out" } : { ...base, ...as, state: "failed", reason: run.failed };
      if (who?.signedIn === false) return { ...base, state: "signed-out", reason: "Sign in to your MOSS account again to go on with it." };
      return { ...base, ...as, state: "signed-in" };
    }
    if (provider !== undefined) {
      const material = await readCredentialMaterial(deps.secrets, modelPluginSlotFor(provider).account).catch(() => null);
      if (material !== null) {
        const expired = material.kind === "oauth" && material.refreshToken === undefined && material.expiresAt !== undefined && material.expiresAt <= now();
        return { ...base, state: expired ? "expired" : "signed-in" };
      }
    } else if (name !== undefined) {
      const v = await deps.pluginSecrets.get({ owner: { kind: "plugin", pluginId: id }, name }).catch(() => null);
      if (v !== null) return { ...base, state: "signed-in" };
      // Signed out by a refused renewal: say so, and what to do.
      const ended = n.entry.method === "oauth-pkce" ? await deps.oauthRenewal?.refusedReason(id, name) : undefined;
      if (ended !== undefined && run === undefined) return { ...base, state: "signed-out", reason: ended.slice(0, 2000) };
    }
    if (run !== undefined) return { ...base, state: "failed", reason: run.failed.slice(0, 2000) };
    return { ...base, state: "signed-out" };
  };
  /** The remote MCP server a number past the manifest's own sign-ins stands for. */
  const connectorAt = (id: string, index: number): string | undefined => deps.connectors?.servers(id)[index - authEntriesOf(record(id)).length];
  const connectorView = async (id: string, index: number, server: string): Promise<PluginAuthView | undefined> => {
    const v = index > 31 ? undefined : await deps.connectors?.signIns.view(id, server);
    return v === undefined ? undefined : { index, method: "oauth-pkce", ...((deps.connectors?.servers(id).length ?? 0) > 1 ? { name: serverWords(server) } : {}), ...v };
  };
  const announce = async (id: string, index: number): Promise<void> => {
    if (deps.changed === undefined) return;
    try {
      const connector = connectorAt(id, index);
      if (connector !== undefined) {
        // One that is no sign-in now (signed out, and its server not asked again yet) is told as signed out.
        await deps.changed(id, (await connectorView(id, index, connector)) ?? { index, method: "oauth-pkce", state: "signed-out" });
        return;
      }
      const { n, provider } = numbered(id, index);
      await deps.changed(id, await view(id, n, provider));
    } catch { /* the plugin went away meanwhile */ }
  };
  /** After a key changed: the live sessions on each provider it covers are replaced, a slot's or a plugin's own. */
  const afterKeyChange = async (providers: readonly string[]): Promise<void> => {
    for (const provider of providers) {
      try { await deps.credentialChanged?.(provider); } catch (err) { deps.log?.(`[plugin-auth] refreshing after ${provider}'s sign-in failed (${errorClass(err)})`); }
    }
  };
  /** Runs a background sign-in to its end: the entry shows `refreshing` meanwhile, `failed` with the reason after. */
  const background = (id: string, index: number, covers: readonly string[], done: Promise<void>, say?: (err: unknown) => string | undefined): void => {
    const key = `${id}#${index}`;
    running.set(key, "refreshing");
    void announce(id, index);
    void done.then(
      async () => { pages.delete(key); running.delete(key); await afterKeyChange(covers); await announce(id, index); },
      async (err: unknown) => {
        pages.delete(key);
        // The error's class only, never its message: that could carry what the provider sent back.
        running.set(key, { failed: say?.(err) ?? `the sign-in didn't finish (${errorClass(err)})` });
        deps.log?.(`[plugin-auth] ${id} sign-in ${index} failed (${errorClass(err)})`);
        await announce(id, index);
      },
    );
  };
  /** Those who wait for the person's sign-in to their account; each is called once. */
  const accountWaiters = new Set<() => void>();
  /** Turned on before the account is signed in: it goes on by itself once it is, if the person finishes that within the time a sign-in has. */
  const accountSignedIn = (): Promise<void> => new Promise<void>((resolve, reject) => {
    const done = (): void => { clearTimeout(timer); resolve(); };
    const timer = setTimeout(() => { accountWaiters.delete(done); reject(new ContractError("timeout", "You didn't sign in to your MOSS account. Try again.")); }, deps.accountWaitMs ?? 10 * 60_000);
    timer.unref?.();
    accountWaiters.add(done);
  });
  /** Turns on a provider reached with the person's account, once the service says it serves them; a refusal leaves it off, in its own words. */
  const useAccount = async (id: string, r: PluginRecord, provider: string | undefined): Promise<void> => {
    if (provider === undefined || deps.host === undefined) throw new ContractError("refused", "only a model plugin MOSS ships is reached with your MOSS account");
    const item = { owner: { kind: "plugin" as const, pluginId: id }, name: ACCOUNT_USE };
    await deps.pluginSecrets.set(item, "on");
    const handlerName = (r.manifest as { contributes?: { models?: { adapter?: string }[] } }).contributes?.models?.[0]?.adapter ?? "";
    let served: CredentialStatus;
    try {
      served = await deps.host.invoke<CredentialStatus>({ pluginId: id, handler: handlerName, method: "validateCredential", args: { connection: { providerId: provider }, stallTimeoutMs: 20_000 }, caller: { kind: "core" } });
    } catch (err) {
      deps.log?.(`[plugin-auth] ${id} couldn't be asked whether it serves this account (${errorClass(err)})`);
      served = { ok: false, code: "network", message: "It can't be reached right now. Try again in a moment." };
    }
    if (!served.ok) {
      await deps.pluginSecrets.delete(item);
      throw new ContractError("refused", served.message);
    }
  };
  const turnOnByAccount = async (id: string, index: number, r: PluginRecord, provider: string | undefined): Promise<{ state: PluginAuthView["state"] }> => {
    const covers = provider === undefined ? [] : [provider];
    if ((await deps.account?.())?.signedIn !== true) {
      background(id, index, covers, accountSignedIn().then(() => useAccount(id, r, provider)), (err) => (err instanceof ContractError ? err.message : undefined));
      return { state: "refreshing" };
    }
    await useAccount(id, r, provider);
    running.delete(`${id}#${index}`);
    await afterKeyChange(covers);
    await announce(id, index);
    return { state: "signed-in" };
  };
  const runCoreFlow = async (id: string, index: number, flow: string, provider: string | undefined): Promise<{ state: PluginAuthView["state"]; authorizeUrl?: string }> => {
    if (flow === SAVED_KEY_FLOW) {
      const key = provider === CLAUDE_ON_GOOGLE ? keyFromGemini(await deps.secrets.get(modelPluginSlotFor(GEMINI_ON_GOOGLE).account)) : undefined;
      if (key === undefined) throw new ContractError("refused", "There is no key saved for Google Vertex AI here.");
      await writeCredentialMaterial(deps.secrets, modelPluginSlotFor(CLAUDE_ON_GOOGLE).account, { kind: "api-key", key });
      await afterKeyChange([CLAUDE_ON_GOOGLE]);
      for (const n of authEntriesOf(record(id))) await announce(id, n.index);
      return { state: "signed-in" };
    }
    if (flow !== "xai-device") throw new ContractError("refused", `the ${flow} sign-in runs from its own door (provider.login), not here`);
    if (provider === undefined) throw new ContractError("refused", "xAI's device sign-in is for its bundled model plugin only");
    const store = storeIntoSlot(deps.secrets, modelPluginSlotFor(provider).account);
    let resolveUrl!: (url: string) => void;
    const url = new Promise<string>((res) => { resolveUrl = res; });
    const run = deps.xaiDevice !== undefined
      ? deps.xaiDevice(store, resolveUrl)
      : startXaiLogin(store, { onAuthStatus: (s) => { const u = urlIn(s.output); if (u !== undefined) resolveUrl(u); } });
    background(id, index, [provider], run.then(() => undefined));
    const first = await Promise.race([url, run.then(() => undefined, () => undefined)]);
    if (typeof first === "string" && running.get(`${id}#${index}`) === "refreshing") pages.set(`${id}#${index}`, first);
    return { state: "refreshing", ...(typeof first === "string" ? { authorizeUrl: first } : {}) };
  };

  const servedProviders = (): { provider: string; pluginId: string }[] => {
    if (deps.modelProviders !== undefined) return [...deps.modelProviders()];
    const byProvider = installedModelPlugins()?.snapshot?.set.byProvider;
    return byProvider === undefined ? [] : [...byProvider].map(([provider, e]) => ({ provider, pluginId: e.input.pluginId }));
  };

  const accountEntries = (): { provider: string; pluginId: string; n: NumberedEntry }[] =>
    servedProviders().flatMap(({ provider, pluginId }) => {
      const r = deps.registry.get(pluginId);
      if (r === undefined || !usesAccount(r) || bundledModelProviderOf(r) !== provider) return [];
      return authEntriesOf(r).filter((n) => n.provider === provider && isAccountFlow(n.entry)).slice(0, 1).map((n) => ({ provider, pluginId, n }));
    });
  const accountProvidersOn = async (): Promise<Set<string>> => {
    const read = await Promise.all(accountEntries().map(async (e) => ((await view(e.pluginId, e.n, e.provider)).state === "signed-in" ? [e.provider] : [])));
    return new Set(read.flat());
  };

  return {
    accountProvidersOn,

    async accountChanged() {
      if ((await deps.account?.())?.signedIn === true) for (const go of [...accountWaiters]) { accountWaiters.delete(go); go(); }
      for (const { provider, pluginId, n } of accountEntries()) {
        if (!(await accountUseOn(deps.pluginSecrets, pluginId))) continue;
        await afterKeyChange([provider]);
        await announce(pluginId, n.index);
      }
    },

    async signedInProviders() {
      const out = await accountProvidersOn();
      for (const { provider, pluginId } of servedProviders()) {
        const r = deps.registry.get(pluginId);
        if (r === undefined || bundledModelProviderOf(r) !== undefined) continue;
        // A `models` entry's own sign-ins, and the manifest's own (which cover every provider the plugin serves). A
        // provider with none of either takes no key (a local model).
        const own = authEntriesOf(r).filter((n) => !n.computer && (n.provider === provider || n.provider === undefined));
        if (own.length === 0) { out.add(provider); continue; }
        const views = await Promise.all(own.map((n) => view(pluginId, n, undefined)));
        if (views.some((v) => v.state === "signed-in")) out.add(provider);
      }
      return out;
    },

    keylessProviders() {
      const out = new Set<string>();
      if (localModel() !== undefined) out.add(LOCAL_PROVIDER_ID);
      for (const { provider, pluginId } of servedProviders()) {
        const r = deps.registry.get(pluginId);
        if (r === undefined || bundledModelProviderOf(r) === undefined) continue;
        if (MOSS_CREDENTIAL_INVENTORY.some((s) => s.provider === provider)) continue;
        if (authEntriesOf(r).some((n) => !n.computer && (n.provider === provider || n.provider === undefined))) continue;
        // 2026-11-24: only a LOCAL server is had with no key (the catalog's `local-none`: Ollama, LM Studio, llama.cpp, ...).
        // A remote service that declares no key entry (uncloseai, whose keyless beta closed: "This endpoint needs an API
        // key, and key registration is closed") is not a provider the person has; it counts only once a key is set for it.
        const kinds = activeCatalog().providers.find((p) => p.id === provider)?.authKinds ?? [];
        if (!kinds.includes("local-none")) continue;
        // 2026-11-24: not a server the engine's prober asked and found silent (within its cache time). One not asked yet
        // stays had for a named model, as before: it is never counted as added until it answers (`setup-state.ts`).
        if (localServers()?.silent().has(provider) === true) continue;
        out.add(provider);
      }
      return out;
    },

    unsignableProviders() {
      const out = new Set<string>();
      for (const { provider, pluginId } of servedProviders()) {
        const r = deps.registry.get(pluginId);
        if (r === undefined || bundledModelProviderOf(r) === undefined) continue;
        if (MOSS_CREDENTIAL_INVENTORY.some((s) => s.provider === provider)) continue;
        if (authEntriesOf(r).some((n) => !n.computer && (n.provider === provider || n.provider === undefined))) continue;
        if ((activeCatalog().providers.find((p) => p.id === provider)?.authKinds ?? []).includes("local-none")) continue;
        out.add(provider);
      }
      return out;
    },

    modelPluginsReady() {
      return deps.modelProviders !== undefined || installedModelPlugins()?.snapshot !== undefined;
    },

    async list(id) {
      const r = record(id);
      const bundled = bundledModelProviderOf(r);
      // One reached with the account isn't offered while its plugin isn't there: it has nothing to hold until then.
      const own = authEntriesOf(r).filter((n) => r.state !== "off" || !isAccountFlow(n.entry));
      const connectors = deps.connectors?.servers(id) ?? [];
      const views = await Promise.all([
        ...own.map((n) => view(id, n, bundled !== undefined && n.provider === bundled ? bundled : undefined)),
        ...connectors.map((server, k) => connectorView(id, own.length + k, server)),
      ]);
      const offered = views.filter((v): v is PluginAuthView => v !== undefined);
      if (bundled !== CLAUDE_ON_GOOGLE) return offered;
      const saved = !offered.some((v) => v.method === "api-key" && v.state === "signed-in")
        && keyFromGemini(await deps.secrets.get(modelPluginSlotFor(GEMINI_ON_GOOGLE).account).catch(() => null)) !== undefined;
      return offered.flatMap((v) => (v.secret !== SAVED_KEY_HANDLER ? [v] : saved ? [{ ...v, name: SAVED_KEY_NAME, state: v.state === "signed-in" ? "signed-out" as const : v.state }] : []));
    },

    originsOf(id) {
      const r = record(id);
      const bundled = bundledModelProviderOf(r);
      return new Map(authEntriesOf(r).map((n) => {
        const item = itemOf(id, n, bundled !== undefined && n.provider === bundled ? bundled : undefined);
        const { from, renewsOn } = originOf(item, n);
        return [n.index, JSON.stringify([item === undefined ? null : origins.versionOf(item), from, renewsOn])] as const;
      }));
    },

    async signIn(id, index, key) {
      const connector = connectorAt(id, index);
      if (connector !== undefined) {
        if (key !== undefined) throw new ContractError("invalid", "this sign-in takes no key");
        return deps.connectors!.signIns.signIn(id, connector);
      }
      const { n, provider, covers } = numbered(id, index);
      const entry = n.entry;
      const runKey = `${id}#${index}`;
      // One that waits for the person's account goes on waiting, whichever way they sign in to it.
      if (running.get(runKey) === "refreshing" && isAccountFlow(entry)) return { state: "refreshing" };
      // Pressed again while its page is open somewhere, or closed by mistake: the same page again, and still one sign-in.
      if (running.get(runKey) === "refreshing" && key === undefined) {
        const page = pages.get(runKey);
        return { state: "refreshing", ...(page !== undefined ? { authorizeUrl: page } : {}) };
      }
      if (entry.method === "api-key") {
        if (key === undefined) throw new ContractError("invalid", "an API key sign-in needs the key");
        // The file Google gives is JSON on several lines: kept on one, once it is known to be one of those.
        const google = provider === CLAUDE_ON_GOOGLE || provider === GEMINI_ON_GOOGLE ? googleKeyToKeep(key) : undefined;
        if (google !== undefined && "refused" in google) throw new ContractError("invalid", google.refused);
        if (google !== undefined) key = google.key;
        const refusal = credentialValueRefusal(key);
        if (refusal !== undefined) throw new ContractError("invalid", refusal.message);
        const value = key.trim();
        if (provider !== undefined) await writeCredentialMaterial(deps.secrets, modelPluginSlotFor(provider).account, { kind: "api-key", key: value });
        else await deps.pluginSecrets.set({ owner: { kind: "plugin", pluginId: id }, name: entry.secret }, value);
        running.delete(runKey);
        await afterKeyChange(covers);
        await announce(id, index);
        return { state: "signed-in" };
      }
      if (key !== undefined) throw new ContractError("invalid", `a ${entry.method} sign-in takes no key`);
      if (entry.method === "oauth-pkce") {
        // A third party's code exchange goes as its renewals do: its pinned fetch, the timeout, no redirect.
        const flow = deps.oauth !== undefined ? deps.oauth(entry)
          : defaultOAuth(entry, provider !== undefined ? undefined : { fetch: pluginTokenFetch(deps.registry.get(id)), timeoutMs: TOKEN_TIMEOUT_MS, noRedirect: true });
        const stored = flow.tokens.then(async (t) => {
          if (provider !== undefined) {
            await writeCredentialMaterial(deps.secrets, modelPluginSlotFor(provider).account, {
              kind: "oauth", accessToken: t.accessToken,
              ...(t.refreshToken !== null ? { refreshToken: t.refreshToken } : {}),
              expiresAt: t.expiresAt,
              ...(t.accountId !== null ? { accountId: t.accountId } : {}),
              ...(t.idToken !== null ? { idToken: t.idToken } : {}),
            });
          } else {
            await deps.pluginSecrets.set({ owner: { kind: "plugin", pluginId: id }, name: entry.secret }, t.accessToken);
            // What renews it, kept apart from the plugin's own item (the refresh token never reaches the plugin).
            await deps.oauthRenewal?.remember(id, entry.secret, t);
          }
        });
        background(id, index, covers, stored);
        const authorizeUrl = await flow.authorizeUrl.catch((err: unknown) => {
          throw new ContractError("refused", `the sign-in couldn't start (${errorClass(err)})`);
        });
        if (running.get(runKey) === "refreshing") pages.set(runKey, authorizeUrl);
        return { state: "refreshing", authorizeUrl };
      }
      if (entry.method === "custom") {
        if (deps.host === undefined) throw new ContractError("refused", "the plugin host isn't running");
        const asked = await deps.host.invoke<unknown>({ pluginId: id, handler: entry.handler, args: {}, caller: { kind: "core" } as never });
        const named = asked as { flow?: unknown; id?: unknown } | null;
        if (named === null || typeof named !== "object" || named.flow !== "core" || typeof named.id !== "string") {
          throw new ContractError("refused", `${id}'s ${entry.handler} handler names no sign-in flow the core runs`);
        }
        return runCoreFlow(id, index, named.id, provider);
      }
      return isAccountFlow(entry) ? turnOnByAccount(id, index, record(id), provider) : runCoreFlow(id, index, entry.flow, provider);
    },

    async announceConnector(id, server) {
      const at = deps.connectors?.servers(id).indexOf(server) ?? -1;
      if (at >= 0) await announce(id, authEntriesOf(record(id)).length + at);
    },

    async announceAll(id) {
      for (const n of authEntriesOf(record(id))) await announce(id, n.index);
    },

    async signOut(id, index) {
      const connector = connectorAt(id, index);
      if (connector !== undefined) return deps.connectors!.signIns.signOut(id, connector);
      const { n, provider, covers } = numbered(id, index);
      running.delete(`${id}#${index}`);
      pages.delete(`${id}#${index}`);
      if (isAccountFlow(n.entry)) await deps.pluginSecrets.delete({ owner: { kind: "plugin", pluginId: id }, name: ACCOUNT_USE });
      else if (provider !== undefined) {
        if (provider === "codex-oauth") {
          const out = await removeCredential(deps.secrets, provider);
          if ("code" in out) throw new ContractError("refused", out.message);
        } else {
          await clearCredentialMaterial(deps.secrets, modelPluginSlotFor(provider).account);
        }
      } else {
        const name = secretName(n.entry);
        if (name !== undefined) await deps.pluginSecrets.delete({ owner: { kind: "plugin", pluginId: id }, name });
        if (name !== undefined && n.entry.method === "oauth-pkce") await deps.oauthRenewal?.forget(id, name);
      }
      // The live sessions on what the key covered are replaced: none goes on with a key the user took back.
      await afterKeyChange(covers);
      try { await deps.signedOut?.(covers); } catch (err) { deps.log?.(`[plugin-auth] after a sign-out (${errorClass(err)})`); }
      await announce(id, index);
    },

    async localStatus(id) {
      const servers = localServers();
      if (servers === undefined) return undefined;
      const models = (deps.registry.get(id)?.manifest as { contributes?: { models?: { provider?: unknown }[] } } | undefined)?.contributes?.models ?? [];
      const catalog = activeCatalog();
      const local = models.map((m) => m.provider).filter((p): p is string => typeof p === "string" && isLocalServerProvider(catalog, p));
      if (local.length === 0) return undefined;
      // The page opening is its explicit ask: asked again (at most once a second per server).
      const answers = await servers.ask({ force: true });
      const running = local.filter((p) => answers.has(p));
      return { running: running.length > 0, models: running.reduce((n, p) => n + chatModels(answers.get(p)).length, 0) };
    },
  };
}

/** The handlers lane C's server mounts. Signing in and out is the user's alone. */
export function pluginAuthMethods(auth: PluginAuth, o: { /** This environment's name. */ self?: () => string; openCard?: CardOpener; nameOf?: (id: string) => string | undefined; /** Whether the plugin is of the bundled tree, by its install record: only then does its name stand in the title. */ bundled?: (id: string) => boolean } & CardYesOutput = {}): Record<string, MethodHandler> {
  const M = PLUGINS_METHODS;
  return {
    [M.pluginAuthList.name]: handler(M.pluginAuthList, async (p) => {
      namedHere(p.computer, o.self);
      const [list, local] = await Promise.all([auth.list(p.id), auth.localStatus?.(p.id).catch(() => undefined)]);
      return { auth: list, ...(local !== undefined ? { local } : {}) };
    }),
    [M.pluginAuthSignIn.name]: handler(M.pluginAuthSignIn, async (p, ctx) => {
      requireUser(ctx, "sign in");
      return auth.signIn(p.id, p.index, p.key);
    }),
    [M.pluginAuthSignOut.name]: handler(M.pluginAuthSignOut, async (p, ctx) => {
      requireUser(ctx, "sign out");
      if (p.card !== true) {
        await auth.signOut(p.id, p.index);
        return { ok: true as const };
      }
      // From the Plugins page (main sets `card`): a click there never deletes a sign-in by itself.
      if (o.openCard === undefined) throw new ContractError("refused", "signing out from this page needs a sealed card, and this environment's approval broker isn't running");
      const name = o.nameOf?.(p.id) ?? p.id;
      const opened = await o.openCard({
        kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-sign-out", options: verbs("Sign out"),
        words: { title: titleWithName({ kind: "bundled", bundled: o.bundled?.(p.id) === true }, name, (n) => `Sign out of ${n}?`, "Sign out of a plugin?"), does: `sign out of ${nameInLine(name) ?? "this plugin"} here and delete its saved sign-in`, acts: nameInLine(name) === undefined ? ["source"] : [] },
        // The plugin's name is its own text: a row of its own, never a word of the engine's title.
        fields: { title: { type: "text", text: titleWithName({ kind: "bundled", bundled: o.bundled?.(p.id) === true }, name, (n) => `Sign ${n} out?`, "Sign out of this plugin?") }, source: { type: "rows", rows: [{ label: "Plugin", value: name, name: true }] }, detail: { type: "list", items: ["Its saved sign-in on this environment is deleted."] } },
      });
      onCardYes(o, opened.card, "plugin-sign-out", opened.allowed, async () => {
        await auth.signOut(p.id, p.index);
        return undefined;
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", `${name} wasn't signed out`);
        return { ok: true as const };
      }
      return { applied: false as const, card: opened.card };
    }),
  };
}

/** Key sync: a key or a sign-in changed on another computer, or which computer renews one did (`origins.watch`). Each sign-in that
 *  moved is told to `emit` (the `plugin_auth_changed` event the apps' rows read again on), `quietMs` after the first news of it,
 *  so a catch-up burst of hundreds of records is one event per sign-in. What didn't move is neither read nor told: the origins say
 *  "may have changed" for every renewed lease (every 10 s with a paired computer) and every link's news, and each event makes
 *  every open app read its sign-ins again. Returns what stops it. */
export function announceAuthOnOrigins(o: {
  origins: Pick<KeyOrigins, "watch">;
  registry: { list(): PluginRecord[] };
  auth: Pick<PluginAuth, "list" | "originsOf">;
  emit(id: string, auth: PluginAuthView): void;
  quietMs?: number;
}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = (): Map<string, Map<number, string>> => new Map(o.registry.list().filter((r) => authEntriesOf(r).length > 0).map((r) => [r.id, o.auth.originsOf(r.id)]));
  let told = read();
  const off = o.origins.watch(() => {
    // From the first news on, never put off by more of it: news that keeps coming would keep a real change from being told.
    timer ??= setTimeout(() => {
      timer = undefined;
      const before = told;
      told = read();
      for (const [id, now] of told) {
        const moved = new Set([...now].filter(([index, origin]) => before.get(id)?.get(index) !== origin).map(([index]) => index));
        if (moved.size === 0) continue;
        // A listing that failed told nobody: the next change tries it again.
        void o.auth.list(id).then((views) => { for (const v of views) if (moved.has(v.index)) o.emit(id, v); }, () => { told.delete(id); });
      }
    }, o.quietMs ?? 400);
    (timer as { unref?: () => void }).unref?.();
  });
  return () => { off(); if (timer !== undefined) clearTimeout(timer); timer = undefined; };
}
