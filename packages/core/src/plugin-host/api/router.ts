// The plugin API's router in the core (spec §5.4 "The plugin API" and "Capabilities"; the PluginHost contract's
// `ApiRouter`). Every call a plugin's host half makes comes here, after `guardApiRouter` has checked that the plugin
// runs in the process the call came from and that a `moss`-only call came from the `moss` process (S4).
//
// The router is the one capability gate (fails closed):
// * a path that isn't in the plugin SDK's `API_CALLS` doesn't exist (`refused`), whatever the plugin declared;
// * a call needs the capability the catalog names, read from the plugin's own record (the capabilities its OK granted,
//   never from the call: `call:<top-level id>` for `commands.run` (the command's plugin, found by its namespace) and
//   `network:<host>` for `net.fetch` (the URL's host);
// * a call where it doesn't exist (`secrets.get` outside a process of the plugin's own, `ui.send` from a component …)
//   is refused the same way;
// * a plugin that isn't on and running has no API: `plugin_stopped` with its state;
// * a call the catalog marks not served yet (`notYet`) answers `refused` with why ("isn't available yet"); one it has
//   that no handler here serves answers `refused` ("not served on this computer"), never a guess.
//
// A call for a side of the engine that is still starting (`not_yet`) is held until the start has ended and then made again, checks
// included, when a page made it or when it is a watch: what a person sees and what a part listens to is there as soon as that side is.
// A host half's own call is answered at once: the engine's start waits for the plugins', so one that waited for the engine would hold
// both up.
//
// The handlers get the caller the core bound (R7): the session whose tool call the plugin is serving, or the plugin
// itself, and never anything the plugin wrote.
import { apiCallAllowed, API_CALLS, listenerArgOf, withImplied, type ApiCallInfo, type ApiCallPath } from "@waifucave/moss-plugin-sdk";
import { isKindFamily, kindCapability, type Caller, type DataKind, type HostProcess } from "@waifucave/moss-protocol";
import { ContractError, isContractError } from "../../contracts/common";
import type { ApiRouter } from "../../contracts/plugin-host";
import { RUNNING_STATES, type PluginRecord, type PluginRegistry } from "../../contracts/plugin-registry";

/** What a handler gets: the plugin (its record as the core holds it), where the call came from, and whom it acts for. */
export interface ApiCallContext {
  pluginId: string;
  process: HostProcess | "ui";
  caller: Caller;
  record: PluginRecord;
  path: ApiCallPath;
  /** A component's call: the session it shows. */
  session?: string;
  /** The core's own record of the call this one was made inside, when it was made inside one (`InvocationTable`): its
   *  id, and for a tool call the `host` MCP server and tool it runs. A live picture is keyed to it. */
  invocation?: { id: string; server?: string; tool?: string };
}

export type ApiHandler = (ctx: ApiCallContext, args: readonly unknown[]) => unknown;
export type ApiHandlers = Partial<Record<ApiCallPath, ApiHandler>>;

export interface ApiRouterOptions {
  registry: Pick<PluginRegistry, "get">;
  /** The handlers each area serves (`pointsApi`, `storageApi`, `settingsApi` …); a later one wins. Read on every call,
   *  so a list the owner changes later (`DaemonPluginHost.addApiHandlers`) takes effect at once. */
  handlers: readonly ApiHandlers[];
  /** The top-level plugin whose namespace a command name starts with (`commands.run`'s target), or undefined. */
  commandOwner?: (name: string) => string | undefined;
  /** Whether `network:` capabilities reach a host (`net.fetch`'s target). Absent: no host is reached. */
  allowNetwork?: (capabilities: readonly string[], host: string, port?: number) => boolean;
  /** The origin the USER set for a plugin's provider (`providers.<id>.baseUrl`, runtime-sdk/model-plugins/
   *  user-endpoint.ts), read at each call: the plugin's `net.fetch` reaches that origin as if its OK listed it, beside
   *  the hosts its OK does list. */
  userEndpoint?: (pluginId: string) => string | undefined;
  /** A plugin's record with the hosts its settings name in its `network:` entries (runtime-sdk/model-plugins/
   *  setting-hosts.ts), read at each `net.fetch` and `net.socket`, and the setting one of them still waits for. */
  settingHosts?: (record: PluginRecord) => { record: PluginRecord; missing?: string };
  /** The kind (`sessions` or `bots`) of a live picture by its id: `pictures.open` is gated by the kind of the picture it
   *  opens (`picture.read.<kind>`), never by anything the call says. A picture that isn't there has none. */
  pictureKind?: (id: string) => DataKind | undefined;
  /** While the engine's sides are still coming up: settles when their start has ended. Undefined once it has. */
  starting?: (path: string) => Promise<unknown> | undefined;
  /** The longest a call is held for that. */
  startWaitMs?: number;
}

/** Well inside the time a client waits for an answer (30 s); a longer start is asked for again (`not_yet`). */
export const START_WAIT_MS = 15_000;

const within = (p: Promise<unknown>, ms: number): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  const done = (): void => { clearTimeout(timer); resolve(); };
  p.then(done, done);
});

/** The states in which a plugin's host half may use the API (`grantsInForce`'s, for its other connections). */
const LIVE: ReadonlySet<string> = RUNNING_STATES;

/** The handler a list serves for a path: the last one that has it. */
export function handlerOf(list: readonly ApiHandlers[], path: ApiCallPath): ApiHandler | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    const h = list[i]!;
    if (Object.hasOwn(h, path) && h[path] !== undefined) return h[path];
  }
  return undefined;
}

export function createApiRouter(o: ApiRouterOptions): ApiRouter {
  const route = routeOnce(o);
  return async (call) => {
    try {
      return await route(call);
    } catch (err) {
      const held = call.process === "ui" || listenerArgOf(call.path) !== undefined;
      if (!held || !isContractError(err, "not_yet")) throw err;
      // None: the start ended just now.
      const up = o.starting?.(call.path);
      if (up !== undefined) await within(up, o.startWaitMs ?? START_WAIT_MS);
      return await route(call);
    }
  };
}

function routeOnce(o: ApiRouterOptions): ApiRouter {
  return async (call) => {
    const path = call.path as ApiCallPath;
    if (!Object.hasOwn(API_CALLS, path)) throw new ContractError("refused", `${call.path} isn't a call of the plugin API`);
    // Listed in the catalog, served by no side yet (`ApiCallInfo.notYet`): the SDK types it as absent, and here it says why.
    const notYet = (API_CALLS[path] as ApiCallInfo).notYet;
    if (notYet !== undefined) throw new ContractError("refused", `${path} isn't available yet: ${notYet}`, { call: path });
    let record = o.registry.get(call.pluginId);
    if (record === undefined) throw new ContractError("not_installed", `${call.pluginId} isn't installed`);
    if (!record.enabled || !LIVE.has(record.state)) {
      throw new ContractError("plugin_stopped", `${call.pluginId} is ${record.enabled ? record.state : "off"}${record.reason ? `: ${record.reason}` : ""}`);
    }
    const target = targetOf(path, call.args, o.commandOwner, o.pictureKind);
    // A plugin runs its own tree's commands with no `call:` (§5.4: `call:<plugin-id>` is for another plugin's).
    const ownCommand = path === "commands.run" && target?.plugin !== undefined && target.plugin.split("/")[0] === call.pluginId.split("/")[0];
    let missing: string | undefined;
    if ((path === "net.fetch" || path === "net.socket") && o.settingHosts !== undefined) ({ record, missing } = o.settingHosts(record));
    // The user's own endpoint for this plugin's provider counts as a granted host, for that origin's host and port.
    // A socket goes to the same origin at its `wss:` form.
    const userOrigin = (path === "net.fetch" || path === "net.socket") && target?.host !== undefined ? o.userEndpoint?.(call.pluginId) : undefined;
    const asked = originOf(path === "net.socket" ? String(call.args[0]).replace(/^wss:/i, "https:") : call.args[0]);
    let granted = userOrigin !== undefined && userOrigin === asked ? [...record.granted, `network:${hostEntryOf(target!.host!, target!.port)}`] : record.granted;
    // A capability that is another's for more things (`plugins.manage` reads too) carries that other with it.
    granted = withImplied(granted);
    if (!ownCommand && !apiCallAllowed(path, call.process, granted, target, o.allowNetwork)) {
      if (missing !== undefined) throw new ContractError("refused", `Enter “${missing}” in this provider's settings first: it is empty, or can't stand in an address.`, { call: path });
      throw new ContractError("refused", refusal(path, call.process, target), { call: path });
    }
    const fn = handlerOf(o.handlers, path);
    if (fn === undefined) throw new ContractError("refused", `${path} is not served on this environment`, { call: path });
    return await fn({ pluginId: call.pluginId, process: call.process, caller: call.caller, record, path, ...(call.session !== undefined ? { session: call.session } : {}), ...(call.invocation !== undefined ? { invocation: call.invocation } : {}) }, call.args);
  };
}

/** A URL's origin, or undefined. */
function originOf(raw: unknown): string | undefined {
  try {
    const u = new URL(typeof raw === "string" ? raw : raw instanceof URL ? raw.href : "");
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A `network:` entry naming exactly one host and port (an IPv6 address in brackets). */
function hostEntryOf(host: string, port: number | undefined): string {
  const h = host.includes(":") ? `[${host}]` : host;
  return port === undefined ? h : `${h}:${port}`;
}

/** The target a capability is checked against: a command's plugin, a URL's host. */
function targetOf(path: ApiCallPath, args: readonly unknown[], commandOwner?: (name: string) => string | undefined, pictureKind?: (id: string) => DataKind | undefined): { plugin?: string; host?: string; port?: number; kind?: DataKind } | undefined {
  // A family by kind (`activity.read.*`, `picture.read.*`): the kind the call reaches. A call naming none has no target,
  // and the capability check refuses it (`apiCallAllowed`).
  if (path === "activity.list" || path === "activity.watch" || path === "pictures.list" || path === "pictures.watch") {
    return args[0] === "sessions" || args[0] === "bots" ? { kind: args[0] } : undefined;
  }
  if (path === "pictures.open") {
    const kind = typeof args[0] === "string" ? pictureKind?.(args[0]) : undefined;
    if (kind === undefined) throw new ContractError("not_found", "no such live picture");
    return { kind };
  }
  if (path === "commands.run") {
    const name = args[0];
    if (typeof name !== "string") return undefined;
    const owner = commandOwner?.(name);
    if (owner === undefined) throw new ContractError("not_installed", `no command ${name} is installed`);
    return { plugin: owner };
  }
  if (path === "net.fetch" || path === "net.socket") {
    const raw = args[0];
    let url: URL;
    try {
      url = new URL(typeof raw === "string" ? raw : raw instanceof URL ? raw.href : "");
    } catch {
      throw new ContractError("invalid", `${path} takes an absolute URL`);
    }
    if (path === "net.socket") {
      if (url.protocol !== "wss:") throw new ContractError("invalid", "net.socket takes a wss URL");
    } else if (url.protocol !== "https:" && url.protocol !== "http:") throw new ContractError("invalid", "net.fetch takes an http or https URL");
    // The port the request goes to: the URL's, or its scheme's (a `network:` entry without a port means 443 or 80).
    return { host: url.hostname.toLowerCase().replace(/^\[|\]$/g, ""), port: url.port === "" ? (url.protocol === "http:" ? 80 : 443) : Number(url.port) };
  }
  return undefined;
}

function refusal(path: ApiCallPath, process: HostProcess | "ui", target?: { plugin?: string; host?: string; kind?: DataKind }): string {
  const info: ApiCallInfo = API_CALLS[path];
  if (info.where === "ui" && process !== "ui") return `${path} exists only in components`;
  if (process === "ui" && info.where !== "both" && info.where !== "ui") return `${path} exists only in a plugin's host code`;
  if (info.where === "own" && process !== "own") return `${path} exists only in a process of the plugin's own`;
  if (info.where === "moss" && process !== "moss") return `${path} exists only in the moss plugin host`;
  // A family by kind names the capability of the kind the call reaches, or both when it named none.
  const family = info.capability !== undefined && isKindFamily(info.capability) ? info.capability : undefined;
  const capability = info.capability === "call:*" ? `call:${target?.plugin ?? "<plugin>"}` : info.capability === "network:*" ? `network:${target?.host ?? "<host>"}`
    : family !== undefined ? (target?.kind !== undefined ? [target.kind] : (["bots", "sessions"] as const)).map((k) => kindCapability(family, k)).join(" or ") : info.capability;
  return `${path} needs the capability ${capability}, which this plugin's OK doesn't list`;
}

/** The argument at `i` as a string, or `invalid`. */
export function stringArg(args: readonly unknown[], i: number, what: string, max = 256): string {
  const v = args[i];
  if (typeof v !== "string" || v.length === 0 || v.length > max) throw new ContractError("invalid", `${what} is a string of 1 to ${max} characters`);
  return v;
}

/** The argument at `i` as a listener function (a watch's), or `invalid`. */
export function listenerArg<T>(args: readonly unknown[], i: number): (value: T) => void {
  const v = args[i];
  if (typeof v !== "function") throw new ContractError("invalid", "a watch takes a listener");
  return v as (value: T) => void;
}
