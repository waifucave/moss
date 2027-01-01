// Whether a session has a plugin: one rule for whom a plugin adds to its lists (`session.contacts`), what it may hand in (`conversation.send`, `note`) and
// which sessions it hears of (`sessions.names`). The person turns a plugin off for one session, or keeps it to bots or to agents (its scope); its
// maker may keep it to some agent backends (`onlyBackends`).
import { topPluginIdOf, type SessionKind } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { partsServe } from "../runtime-sdk/turn-loop/only-backends";

/** A session as the rule reads it. */
export interface ServedSession { id: string; kind: SessionKind; /** Its bot, a side thread's and an agent's too. */ bot?: string; backend?: string; /** The plugins turned off for it. */ off?: readonly string[] }

/** What of the session host the rule needs. */
export interface ServedHost {
  get(id: string): { kind: SessionKind; backend?: string } | undefined;
  callerOf(id: string): { bot?: string };
  pluginsOff(id: string): readonly string[];
}

/** A session of the host, or undefined for one it doesn't have. */
export function servedSession(host: ServedHost, id: string): ServedSession | undefined {
  const view = host.get(id);
  if (view === undefined) return undefined;
  const bot = host.callerOf(id).bot, off = host.pluginsOff(id);
  return { id, kind: view.kind, ...(bot === undefined ? {} : { bot }), ...(view.backend === undefined ? {} : { backend: view.backend }), ...(off.length === 0 ? {} : { off }) };
}

/** Why a session doesn't have a plugin: `off`, the person turned it off there; `not-for`, its scope or its `onlyBackends` leaves the session out. Undefined: it has it. */
export function withoutPlugin(registry: Pick<PluginRegistry, "get">, plugin: string, s: ServedSession): "off" | "not-for" | undefined {
  if (s.off?.some((p) => p === plugin || p === topPluginIdOf(plugin)) === true) return "off";
  return partsServe(registry, plugin, s) ? undefined : "not-for";
}

/** Refuses what a plugin hands a session that doesn't have it, in one line for its maker. `said`: the session as the plugin named it. */
export function refuseWithoutPlugin(registry: Pick<PluginRegistry, "get">, plugin: string, s: ServedSession | undefined, said: string): void {
  const why = s === undefined ? "not-for" : withoutPlugin(registry, plugin, s);
  if (why !== undefined) throw new ContractError("refused", why === "off" ? `${said} has ${plugin} turned off, so nothing was sent` : `${said} doesn't have ${plugin} (its scope or its onlyBackends leaves it out), so nothing was sent`);
}
