// The core's own pages in a window's root (spec §5.8: "the welcome setup guide" and safe mode's "core plugin manager"
// are core, not plugins): what they show, read from the daemon, and the few calls they make. The root draws them
// (src/core/pages.ts) with no plugin code anywhere near; it reaches the daemon only through these calls, which the main
// process checks by name and shape. Pure apart from the client it is handed, so the tests drive it under Bun.
//
// The welcome guide (§3.3) lists the model providers (`models` entries), shows each one's terms before its sign-in
// (§5.7), and signs in with an API key or the provider's own browser sign-in (`plugin.auth.signIn`). A key goes to the
// daemon's credential store and nowhere else: never into a log line or an error message here.
// The plugin manager lists every plugin but the app's own and turns one off or removes it; turning plugins on waits
// for a normal start, where its OK is a sealed card.
import type { WaitingRow } from "./waiting";
import { UNATTENDED_CARD_TIMEOUT_MS } from "@waifucave/moss-protocol";
import type { ModelListing, PluginAuthView, PluginSummary, PointView, SetupState } from "@waifucave/moss-protocol";
import { withSavedKey } from "@waifucave/moss-plugin-sdk/saved-key";
import { SAFE_MODE_PLUGINS } from "./ui/model";
import type { KeyTarget } from "./ui/tree-calls";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { textIn } from "./ui/strings";
import { CORE_STRINGS } from "./ui/core-strings";
import { CLIENT_ERR, RpcCallError } from "./protocol/client";

export interface PageClient {
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

export type CorePage = "welcome" | "plugins" | "key";

export interface ProviderView {
  id: string;
  name: string;
  /** The provider's terms, shown before sign-in: a link, or a short text. */
  terms?: { url: string } | { text: string };
  /** `saved`: the sign-in that takes over a key saved for another provider, when there is one that fits. */
  auth: { index: number; method: PluginAuthView["method"]; state: PluginAuthView["state"]; saved?: number; account?: string; help?: string; reason?: string; from?: PluginAuthView["from"]; renewsOn?: PluginAuthView["renewsOn"] }[];
  /** The catalog providers the plugin serves (its manifest's `models[].provider`): added when setup counts one of them
   *  (2026-11-24: a local server that answers, which takes no key). */
  providers?: string[];
  /** A local server's plugin: whether it answers now, and how many models it lists that can chat. */
  local?: { running: boolean; models: number };
}

interface ModelEntry {
  name?: unknown;
  terms?: unknown;
  auth?: { method?: unknown; help?: unknown }[];
}

/** The model providers, with their terms and sign-ins, in a language. */
export async function listProviders(client: PageClient, lang: string): Promise<ProviderView[]> {
  const { points } = await client.request<{ points: PointView[] }>("point.list");
  const models = points.find((p) => p.name === "models");
  const ids = [...new Set((models?.occupants ?? []).map((o) => o.pluginId))];
  const out: ProviderView[] = [];
  for (const id of ids) {
    const [detail, auth] = await Promise.all([
      client.request<{ plugin: { name: unknown; manifest: Record<string, unknown> } }>("plugin.get", { id }),
      client.request<{ auth: PluginAuthView[]; local?: { running: boolean; models: number } }>("plugin.auth.list", { id }).catch((err: unknown) => {
        // No answer in time, or the connection dropped: not "no sign-ins" (that would count wrong), so the read fails and is asked again.
        if (err instanceof RpcCallError && (err.code === CLIENT_ERR.TIMEOUT || err.code === CLIENT_ERR.CLOSED)) throw err;
        return { auth: [] as PluginAuthView[] };
      }),
    ]);
    const entries = ((detail.plugin.manifest.contributes as { models?: ModelEntry[] } | undefined)?.models ?? []) as ModelEntry[];
    const first = entries[0];
    const helps = entries.flatMap((e) => e.auth ?? []).map((a) => (typeof a.help === "string" ? a.help : undefined));
    const terms = typeof first?.terms === "string" ? (/^https:\/\//.test(first.terms) ? { url: first.terms } : { text: first.terms }) : undefined;
    const providers = [...new Set(entries.map((e) => (e as { provider?: unknown }).provider).filter((x): x is string => typeof x === "string"))];
    out.push({
      id,
      name: textIn(first?.name ?? detail.plugin.name, lang) || id,
      ...(providers.length > 0 ? { providers } : {}),
      ...("local" in auth && auth.local !== undefined ? { local: { running: auth.local.running === true, models: Number(auth.local.models) || 0 } } : {}),
      ...(terms !== undefined ? { terms } : {}),
      auth: withSavedKey(auth.auth).map((a) => ({ index: a.index, method: a.method, state: a.state, ...(a.saved !== undefined ? { saved: a.saved } : {}), ...(a.account !== undefined ? { account: a.account } : {}), ...(a.method === "core" && a.reason !== undefined ? { reason: a.reason } : {}), ...(a.from !== undefined ? { from: a.from } : {}), ...(a.renewsOn !== undefined ? { renewsOn: a.renewsOn } : {}), ...(helps[a.index] !== undefined ? { help: helps[a.index]! } : {}) })),
    });
  }
  return out;
}

/** Whether a provider is signed in already: the guide's rule against an older engine that doesn't answer `setup.state`. */
export function anyReady(providers: readonly ProviderView[]): boolean {
  return providers.some((p) => p.auth.some((a) => a.state === "signed-in" || a.state === "refreshing"));
}

/** A model the guide's picker offers: one of a provider the person added (signed in). */
export interface PickView {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  efforts?: string[];
  defaultEffort?: string;
}

/** The models of the providers the person added, as the guide's picker lists them. */
export async function signedInModels(client: PageClient, lang: string): Promise<PickView[]> {
  const { models } = await client.request<{ models: ModelListing[] }>("models.list", {});
  return models.filter((m) => m.signedIn).map((m) => ({ id: m.id, name: textIn(m.name, lang) || m.id, provider: m.provider, providerName: textIn(m.providerName, lang) || m.provider, ...(m.efforts?.length ? { efforts: m.efforts, defaultEffort: m.defaultEffort } : {}) }));
}

/** Whether the guide opens by itself on this start: the engine's setup isn't ready and the person hasn't skipped it. */
export function guideOpens(state: Pick<SetupState, "ready" | "dismissed">): boolean {
  return !state.dismissed && !state.ready;
}

/** Whether the core's page (the setup guide) steps aside: a pending card the engine's router placed in this program's main
 *  window (its conversation or its strip), or the old home's copy card waiting. A card placed elsewhere (nowhere yet,
 *  another app) leaves it where it is. */
export function guideStepsAside(o: {
  places: Iterable<readonly [string, { kind: string; program?: string; window?: string } | undefined]>;
  pending(cardId: string): boolean;
  program: string;
  window?: string;
  copyWaits: boolean;
}): boolean {
  if (o.copyWaits) return true;
  const window = o.window ?? "main";
  for (const [id, p] of o.places) {
    if (p === undefined || (p.kind !== "conversation" && p.kind !== "strip")) continue;
    if (p.program === o.program && p.window === window && o.pending(id)) return true;
  }
  return false;
}

export interface ManagedPlugin {
  id: string;
  name: string;
  state: string;
  enabled: boolean;
  source: string;
  reason?: string;
  dev: boolean;
  /** A child plugin: it is removed with its parent. */
  child: boolean;
}

/** Every plugin but the app's own (`moss`, `alpha`, which safe mode runs), for the plugin manager. */
export async function listManaged(client: PageClient, lang: string): Promise<ManagedPlugin[]> {
  const { plugins } = await client.request<{ plugins: PluginSummary[] }>("plugin.list");
  return plugins
    .filter((p) => !SAFE_MODE_PLUGINS.includes(p.id.split("/")[0]!))
    .map((p) => ({
      id: p.id,
      name: textIn(p.name, lang) || p.id,
      state: p.state,
      enabled: p.enabled,
      source: p.source,
      ...(p.reason !== undefined ? { reason: p.reason } : {}),
      dev: p.dev,
      child: p.parent !== undefined,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export interface PageDeps {
  client(): PageClient | undefined;
  lang(): string;
  /** Opens a page in the user's own browser (a provider's sign-in or terms). */
  openExternal(url: string): Promise<void>;
  checkpoint?(step?: unknown): string | undefined;
  /** The guide is finished: return to the coding shell. */
  welcomeDone(first?: { model: string; effort?: string }): void;
  /** The page the root should show now, and closing it. */
  page(): CorePage | null;
  noticesMayFloat?(): boolean;
  /** The sessions that wait for the person (waiting.ts), the first rows of the bell's list, and going to one of them. */
  waiting?(): readonly WaitingRow[];
  openSession?(id: string): void;
  /** The app's own notices (lost-work.ts), beside the engine's, and one of them or all seen or put away: true for an id that is one of these. */
  ownNotices?: { rows(): readonly { seen: boolean }[]; take(what: "seen" | "dismiss", id?: string): boolean };
  /** The bell's list was read: whether it holds anything (the shell leaves the bell room), and a notice nobody has seen. */
  noticesRead?(any: boolean, unseen: boolean): void;
  closePage(): void;
  /** The key the app's own key dialog is for (`ui.secret` from the Plugins page): a plugin and one of its secret
   *  settings, named by main, never by the dialog. */
  keyTarget?(): { target: KeyTarget; session: string; shown?: boolean } | undefined;
  /** Whether the daemon has answered with its registry open (its plugin list is not the empty one it gives while opening). */
  registryReady(): boolean;
  environment?(): string | undefined;
  unverified?(): boolean;
  /** The engine failed to start or could not be verified. */
  daemonDown?(): boolean;
  /** How much the home's disk is short of what the engine needs to start: said as why it is down. */
  noRoom?(): string | undefined;
  /** The engine went while the app was open, and none answers yet. */
  engineAway?(): boolean;
  /** What the app says about its release (release.ts): updating before it connects, offline, or waiting for work to finish. */
  releaseNotice?(): unknown;
  /** The person's "Switch now" while a newer app waits to bring its engine in. */
  switchNow?(): void;
  /** "Try again" after the new engine of a release switch did not answer. */
  retryEngine?(): void;
  /** "Install" for the version they went back from, while the app is behind its engine. */
  installUpdate?(): void;
}

/** The calls the root's pages make, by name. Anything else is refused. */
export const PAGE_CALLS = ["page.current", "registry.state", "page.close", "welcome.step", "welcome.shard", "welcome.level", "welcome.providers", "welcome.signIn", "welcome.renewHere", "welcome.openTerms", "welcome.done", "welcome.skip", "welcome.setup", "welcome.sandbox", "welcome.sandboxSetup", "welcome.models", "welcome.setDefault", "welcome.relay", "welcome.setRelay", "plugins.list", "plugins.turnOff", "plugins.remove", "key.view", "key.save", "key.remove", "release.switchNow", "release.retry", "release.install", "notices.list", "notices.seen", "notices.dismiss", "notices.open", "notices.reviewFolder"] as const;
export type PageCall = (typeof PAGE_CALLS)[number];

const ID_RE = /^[a-z][a-z0-9-]*(\/[a-z][a-z0-9-]*)?$/;

/** The key dialog's own refusals, which its page shows as they are, in the window's language. */
const refusal = (lang: string, why: "none-open" | "stale" | "empty" | "too-long" | "sign-in-takes-none" | "not-the-plugins"): Error =>
  new Error(translate({ lang, strings: { ...CORE_STRINGS.en, ...CORE_STRINGS[lang] } }, `moss.core.key.refused.${why}`));

/** A daemon error as the root sees it: its message, with anything the user typed taken out. */
function scrub(err: unknown, secret?: string): Error {
  let message = err instanceof Error ? err.message : String(err);
  if (secret !== undefined && secret !== "") message = message.split(secret).join("…");
  return new Error(message.slice(0, 500));
}

/** One call from a root page, checked by name and shape. */
export async function pageCall(name: string, params: unknown, deps: PageDeps): Promise<unknown> {
  if (!(PAGE_CALLS as readonly string[]).includes(name)) throw new Error("not a call the core's pages make");
  const p = (params !== null && typeof params === "object" ? params : {}) as Record<string, unknown>;
  if (name === "page.current") {
    const placement = deps.noticesMayFloat ? { noticesFloating: deps.noticesMayFloat() } : {};
    // The root asks this when it (re)loads. A key dialog open then is gone with the old document: its target goes too,
    // so a later `ui.secret` isn't refused as "already open" until the app restarts. The user opens it again.
    // Only once a document has shown it: a window still opening for it (its first load) shows it, as asked.
    if (deps.page() === "key" && deps.keyTarget?.()?.shown === true) {
      deps.closePage();
      return { page: null, ...placement };
    }
    return { page: deps.page(), ...placement };
  }
  if (name === "registry.state") {
    const release = deps.releaseNotice?.();
    const environment = deps.environment?.();
    const down = deps.daemonDown?.() === true, full = down ? deps.noRoom?.() : undefined;
    return { ready: deps.registryReady(), ...(environment ? { environment } : {}), ...(deps.engineAway?.() === true ? { away: true } : {}), ...(deps.unverified?.() ? { unverified: true } : {}), ...(down ? { down: true } : {}), ...(full !== undefined ? { full } : {}), ...(release !== undefined ? { release } : {}) };
  }
  if (name === "release.switchNow") {
    deps.switchNow?.();
    return { ok: true };
  }
  if (name === "release.retry") {
    deps.retryEngine?.();
    return { ok: true };
  }
  if (name === "release.install") {
    deps.installUpdate?.();
    return { ok: true };
  }
  if (name === "page.close") {
    deps.closePage();
    return { ok: true };
  }
  if (name === "welcome.step") return deps.checkpoint?.(p.step);
  if (name === "welcome.done") {
    deps.closePage();
    deps.welcomeDone(typeof p.model === "string" && p.model.length <= 200 ?
      { model: p.model, ...(typeof p.effort === "string" && p.effort.length <= 32 ? { effort: p.effort } : {}) } : undefined);
    return { ok: true };
  }
  const client = deps.client();
  if (client === undefined) throw new Error("MOSS Code isn't running");
  // The engine's notices (the root's small pill): the person's own window, on the app's connection. An id is a short plain string; none means every notice.
  if (name === "notices.list") {
    const said = await client.request("notices.list", {});
    const engine = (said as { notices?: unknown } | undefined)?.notices, own = deps.ownNotices?.rows() ?? [];
    const list = Array.isArray(engine) ? [...engine, ...own] : engine;
    const answer = own.length === 0 || !Array.isArray(engine) ? said : { ...(said as object), notices: list };
    const waiting = deps.waiting?.() ?? [];
    if (Array.isArray(list)) deps.noticesRead?.(list.length + waiting.length > 0, list.some((n) => (n as { seen?: unknown } | null)?.seen !== true));
    const windows = process.platform === "win32" && Array.isArray(engine) && engine.length > 0;
    return waiting.length === 0 && !windows ? answer : { ...(answer as object), ...(waiting.length ? { waiting } : {}), ...(windows ? { windows } : {}) };
  }
  if (name === "notices.reviewFolder") {
    if (typeof p.id !== "string" || p.id.length === 0 || p.id.length > 64) throw new Error("Missing folder notice.");
    return client.request("computer.peerFolders.review", { id: p.id }, UNATTENDED_CARD_TIMEOUT_MS + 10_000);
  }
  // Only a session that is in the list now, never one the page names by itself.
  if (name === "notices.open") {
    const row = deps.waiting?.().find((w) => w.open === p.id);
    if (row !== undefined) deps.openSession?.(row.open);
    return { ok: row !== undefined };
  }
  if (name === "notices.seen" || name === "notices.dismiss") {
    const nid = typeof p.id === "string" && p.id.length > 0 && p.id.length <= 64 ? p.id : undefined;
    if (deps.ownNotices?.take(name === "notices.seen" ? "seen" : "dismiss", nid) === true) return { ok: true };
    return client.request(name, nid === undefined ? {} : { id: nid });
  }
  if (name === "welcome.skip") {
    // The engine's: it doesn't open by itself again in either app (Settings opens it again).
    await client.request("setup.dismiss", { dismissed: true });
    deps.closePage();
    return { ok: true };
  }
  if (name === "welcome.shard") {
    const id = "plugin:moss/shell.appearance.shard";
    const list = await client.request<{ computers: { self: boolean; computer: string; entries: { id: string; value?: unknown; change: string }[] }[] }>("settings.list", {});
    const here = list.computers.find(c => c.self);
    const entry = here?.entries.find(e => e.id === id);
    if (!here || entry?.change !== "yes") throw new Error("Shard setting unavailable");
    if (p.value === undefined) return entry.value;
    if (typeof p.value !== "string" || p.value.length > 8192) throw new Error("Invalid shard");
    const result = await client.request<{ applied: boolean }>("settings.set", { computer: here.computer, id, value: p.value });
    if (!result.applied) throw new Error("Shard was not saved");
    return { ok: true };
  }
  if (name === "welcome.level") {
    const { computers } = await client.request<{ computers: { name: string; link?: string; level: string }[] }>("computer.list", {});
    const here = computers.find(c => c.link === "self");
    if (!here) throw new Error("This environment is unavailable.");
    const level = here.level === "automatic" ? "automatic" : "ask-risky";
    if (p.level === undefined) return { level };
    if (p.level !== "ask-risky" && p.level !== "automatic") throw new Error("Review this level in Settings.");
    if (level !== p.level) {
      const result = await client.request<{ applied: boolean; card?: string }>("computer.setLevel", { name: here.name, level: p.level });
      if (!result.applied) return { ok: false, waiting: true, card: result.card, level,
        message: deps.lang().startsWith("ja") ? "カードでの承認を待っています。" : "Waiting for your answer on the approval card." };
    }
    return { ok: true };
  }
  if (name === "welcome.setup") {
    const state = await client.request<SetupState>("setup.state", {});
    if (state.signedOut === undefined) return state;
    // The default model's provider is signed out: the guide says so, in the provider's and the model's own names (any provider).
    const row = await client.request<{ models: ModelListing[] }>("models.list", {}).then((r) => r.models.find((m) => m.id === state.signedOut), () => undefined);
    const lang = deps.lang();
    return { ...state, signedOutAs: { model: row === undefined ? state.signedOut : textIn(row.name, lang) || state.signedOut, provider: row === undefined ? (state.signedOut.split("/")[0] ?? state.signedOut) : textIn(row.providerName, lang) || row.provider } };
  }
  // The Windows sandbox for bots' commands (the guide's Windows step, Settings): where it stands, and the person's press on its button.
  if (name === "welcome.sandbox") return client.request("sandbox.state", {});
  if (name === "welcome.sandboxSetup") return client.request("sandbox.setup", {});
  if (name === "welcome.models") return { models: await signedInModels(client, deps.lang()) };
  if (name === "welcome.relay") {
    const relay = await client.request<Record<string, unknown>>("device.relay.get", {});
    // The relay plugins installed, by what they bring (a `Relay` label), never by id: shown, not offered.
    const listed = await client.request<{ plugins: { id: string; name: unknown; labels?: string[]; reason?: string }[] }>("plugin.list", {}).then((r) => (Array.isArray(r?.plugins) ? r.plugins : []), () => []);
    const lang = deps.lang();
    const plugins = listed.filter((x) => x.labels?.includes("Relay")).map((x) => ({ id: x.id, name: textIn(x.name as never, lang) || x.id, ...(x.reason !== undefined ? { why: x.reason.slice(0, 200) } : {}) }));
    return { ...relay, plugins };
  }
  if (name === "welcome.setRelay") {
    const mode = p.mode === "n0" || p.mode === "off" || p.mode === "custom" ? p.mode : undefined;
    const url = typeof p.url === "string" && p.url.length > 0 && p.url.length <= 2048 ? p.url : undefined;
    if (mode === undefined) throw new Error("which relay?");
    return client.request("device.relay.set", { mode, ...(mode === "custom" && url !== undefined ? { url } : {}) });
  }
  if (name === "welcome.setDefault") {
    const model = typeof p.model === "string" && p.model.length > 0 && p.model.length <= 200 ? p.model : undefined;
    if (model === undefined) throw new Error("which model?");
    return (await client.request<{ setup: SetupState }>("models.setDefault", { model })).setup;
  }
  const id = typeof p.id === "string" && ID_RE.test(p.id) ? p.id : undefined;
  switch (name as PageCall) {
    case "welcome.providers":
      try {
        return { providers: await listProviders(client, deps.lang()) };
      } catch (err) {
        // No answer in time, or the connection dropped: a marked result (a thrown error loses its code on the way to the page),
        // so the page asks again. An engine's own error answer is thrown as it always was, and the page doesn't ask again.
        if (err instanceof RpcCallError && (err.code === CLIENT_ERR.TIMEOUT || err.code === CLIENT_ERR.CLOSED)) return { lost: true, error: scrub(err).message };
        throw err;
      }
    case "welcome.openTerms": {
      if (id === undefined) throw new Error("which provider?");
      const provider = (await listProviders(client, deps.lang())).find((x) => x.id === id);
      if (provider?.terms === undefined || !("url" in provider.terms)) throw new Error("no terms to open");
      await deps.openExternal(provider.terms.url);
      return { ok: true };
    }
    case "welcome.signIn": {
      const index = typeof p.index === "number" && Number.isInteger(p.index) && p.index >= 0 && p.index < 32 ? p.index : undefined;
      const key = typeof p.key === "string" && p.key.trim() !== "" ? p.key.trim() : undefined;
      if (id === undefined || index === undefined) throw new Error("which sign-in?");
      if (key !== undefined && key.length > 8192) throw refusal(deps.lang(), "too-long");
      const account = p.account === "discord" || p.account === "google" ? p.account : undefined;
      let r: { state: string; authorizeUrl?: string };
      try {
        r = await client.request<{ state: string; authorizeUrl?: string }>("plugin.auth.signIn", { id, index, ...(key !== undefined ? { key } : {}) }, 30_000);
      } catch (err) {
        throw scrub(err, key);
      }
      // The provider's own sign-in page, in the user's browser; the core finishes on its redirect.
      let opened = false;
      if (typeof r.authorizeUrl === "string" && /^https:\/\//.test(r.authorizeUrl)) {
        await deps.openExternal(r.authorizeUrl);
        opened = true;
      }
      // One reached with the person's MOSS account, which waits for their sign-in to it.
      if (account !== undefined && r.state === "refreshing") {
        const { url } = await client.request<{ url: string }>("account.signIn", { provider: account }, 15_000);
        if (!/^https:\/\//.test(url)) throw new Error("the sign-in page isn't a secure web address");
        await deps.openExternal(url);
        opened = true;
      }
      return { state: r.state, opened };
    }
    case "welcome.renewHere": {
      // "Renew here instead" on a sign-in whose renewing computer is off: the sign-in's record id, as the core named it.
      const signIn = typeof p.signIn === "string" && p.signIn.length <= 600 && /^(named|plugin):\S+$/.test(p.signIn) ? p.signIn : undefined;
      if (signIn === undefined) throw new Error("which sign-in?");
      const r = await client.request<{ state: string }>("signins.renewHere", { id: signIn }, 90_000);
      return { state: r.state };
    }
    case "plugins.list":
      return { plugins: await listManaged(client, deps.lang()) };
    case "plugins.turnOff":
      if (id === undefined || SAFE_MODE_PLUGINS.includes(id.split("/")[0]!)) throw new Error("not a plugin the manager turns off");
      return client.request("plugin.setEnabled", { id, enabled: false });
    case "key.view":
    case "key.save":
    case "key.remove": {
      // The plugin and the key are main's (keyTarget), never the page's; the field must be a secret by the manifest.
      const open = deps.page() === "key" ? deps.keyTarget?.() : undefined;
      if (open === undefined) throw refusal(deps.lang(), "none-open");
      const { target, session } = open;
      // The dialog that saves or removes is the one main opened for this key (a stale dialog's session is refused).
      if (name !== "key.view" && p.session !== session) throw refusal(deps.lang(), "stale");
      const view = { session, ...(await keyView(client, target, deps.lang())) };
      if (name === "key.view") {
        open.shown = true;
        return view;
      }
      if (name === "key.remove") {
        if (!view.set) return view;
        // The user's own dialog, not a part: no further card for taking their own key out.
        if ("key" in target) await client.request("plugin.settings.set", { id: target.id, key: target.key, value: null });
        else await client.request("plugin.auth.signOut", { id: target.id, index: target.index });
        return { session, ...(await keyView(client, target, deps.lang())) };
      }
      const value = typeof p.value === "string" ? p.value.trim() : "";
      if (value === "") throw refusal(deps.lang(), "empty");
      if (value.length > 8192) throw refusal(deps.lang(), "too-long");
      try {
        if ("key" in target) await client.request("plugin.settings.set", { id: target.id, key: target.key, value });
        else await client.request("plugin.auth.signIn", { id: target.id, index: target.index, key: value }, 30_000);
      } catch (err) {
        throw scrub(err, value);
      }
      return { session, ...(await keyView(client, target, deps.lang())) };
    }
    case "plugins.remove":
      if (id === undefined || id.includes("/") || SAFE_MODE_PLUGINS.includes(id)) throw new Error("not a plugin the manager removes");
      return client.request("plugin.remove", { id });
    default:
      throw new Error("not a call the core's pages make");
  }
}

/** What the key dialog shows: the plugin's name and the field's label (or the sign-in's) from the registry, and whether
 *  a key is stored. */
export async function keyView(client: PageClient, target: KeyTarget, lang: string): Promise<{ plugin: string; label: string; set: boolean }> {
  const { plugin } = await client.request<{ plugin: { name: unknown; manifest: Record<string, unknown> } }>("plugin.get", { id: target.id });
  const name = textIn(plugin.name, lang) || target.id;
  if ("index" in target) {
    const { auth } = await client.request<{ auth: PluginAuthView[] }>("plugin.auth.list", { id: target.id });
    const entry = auth.find((a) => a.index === target.index);
    if (entry?.method !== "api-key") throw refusal(lang, "sign-in-takes-none");
    // One sign-in: the dialog names an empty label in its own words ("API key"). Several (a plugin's
    // own sources): the label is the entry's secret name in words, or every dialog would read alike.
    const label = withSavedKey(auth).length > 1 && entry.secret
      ? entry.secret.replaceAll("-", " ").replace(/^./, (c) => c.toUpperCase())
      : "";
    return { plugin: name, label, set: entry.state === "signed-in" || entry.state === "refreshing" };
  }
  const field = ((plugin.manifest.settings ?? {}) as Record<string, { type?: unknown; title?: unknown }>)[target.key];
  if (field?.type !== "secret") throw refusal(lang, "not-the-plugins");
  const { settings } = await client.request<{ settings: { key: string; set?: boolean }[] }>("plugin.settings.get", { id: target.id });
  return { plugin: name, label: textIn(field.title, lang) || target.key, set: settings.find((x) => x.key === target.key)?.set === true };
}
