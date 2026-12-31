// The rows plugins add to `ListAgents` and `ListSessions`, and the messages `SendMessage` hands them (the point `session.contacts`): others a
// session may write to through a plugin, beside MOSS's own bots and sessions. The engine knows no such plugin: it asks each entry's handler.
//
// * **Only for a session that has the plugin from here:** its scope and `onlyBackends` serve the session, the person hasn't turned it off
//   there, and it is used from the session's own environment (`placeOf`: at home only, or the session is attached nowhere else).
// * **An address is the plugin's id, a colon, and what the plugin calls it** (`letters:pen-pal`), so it never stands for a bot, a session or
//   another plugin's, and where a message goes is known without asking anybody.
// * **What a plugin answers is its own words:** read field by field, one line each, quoted in the rows. A plugin that fails or is slow is
//   said so, and holds nobody up for long.
// * **A message to one is judged as a call of that plugin's tool** (approvals/bot-check.ts `messageKnown`), never as one between sessions.
// * An answer comes back as any message a plugin brings (`conversation.send`).
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PLUGIN_CONTACTS_MAX, topPluginIdOf, type PluginContact, type SessionKind } from "@waifucave/moss-protocol";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { ContractError, isContractError } from "../contracts/common";
import { placeOf } from "../computers/plugin-place";
import { partsServe } from "../runtime-sdk/turn-loop/only-backends";
import { oneLine } from "../runtime-sdk/turn-loop/input";

export const CONTACTS_POINT = "session.contacts";
/** How long a listing waits for a plugin, and a message for its answer. */
const LIST_MS = 4_000, SEND_MS = 30_000;
const ADDRESS_MAX = 120;

/** A session as the rule reads it. */
export interface ContactSession { id: string; kind: SessionKind; bot?: string; backend?: string; /** The plugins turned off for it. */ off?: readonly string[] }

export interface PluginContactsPort {
  registry(): Pick<PluginRegistry, "entries" | "get"> | undefined;
  /** A session that runs here; undefined for any other. */
  session(id: string): ContactSession | undefined;
  /** Whether its tools run on another environment now. */
  attachedElsewhere(id: string): boolean;
  /** Runs an entry's handler (`HostRuntime.invoke`, as the engine). */
  call(e: { plugin: string; handler: string }, method: "list" | "send", args: unknown, o: { session: string; timeoutMs: number }): Promise<unknown>;
}

export interface ContactRows { rows: PluginContact[]; /** The plugins that didn't answer, by name. */ silent: string[] }
export interface NamedContact { to: string; address: string; plugin: string; /** The plugin's name, as its rows are marked. */ name: string }

const Row = z.object({ address: z.string().min(1).max(ADDRESS_MAX).regex(/^[^\s\p{C}]+$/u), name: z.string().optional(), status: z.string().optional(), about: z.string().optional() });
const Answer = z.object({ refused: z.string().optional(), said: z.string().optional() });

export class PluginContacts {
  constructor(readonly port: PluginContactsPort) {}

  /** The plugins that add rows for this session, each once: an entry past a plugin's first isn't read. */
  #serving(id: string): { plugin: string; name: string; handler: string; session: ContactSession }[] {
    const registry = this.port.registry(), session = registry === undefined ? undefined : this.port.session(id);
    if (registry === undefined || session === undefined) return [];
    const out = new Map<string, { plugin: string; name: string; handler: string; session: ContactSession }>();
    for (const c of registry.entries(CONTACTS_POINT)) {
      const handler = (c.value as { handler?: unknown } | null)?.handler, plugin = c.pluginId;
      if (c.state !== "active" || typeof handler !== "string" || out.has(plugin)) continue;
      if (session.off?.some((p) => p === plugin || p === topPluginIdOf(plugin)) === true || !partsServe(registry, plugin, session)) continue;
      if (this.port.attachedElsewhere(id) && placeOf(registry, plugin, {}) !== "home") continue;
      out.set(plugin, { plugin, name: nameOf(registry, plugin), handler, session });
    }
    return [...out.values()];
  }

  async list(id: string): Promise<ContactRows> {
    const asked = await Promise.all(this.#serving(id).map(async (e) => {
      try {
        return { e, rows: await this.port.call(e, "list", { session: seen(e.session) }, { session: id, timeoutMs: LIST_MS }) };
      } catch {
        return { e, rows: undefined };
      }
    }));
    const rows: PluginContact[] = [], silent: string[] = [];
    for (const { e, rows: given } of asked) {
      if (!Array.isArray(given)) { silent.push(e.name); continue; }
      const had = new Set<string>();
      for (const raw of given.slice(0, PLUGIN_CONTACTS_MAX)) {
        const r = Row.safeParse(raw);
        if (!r.success || had.has(r.data.address) || rows.length >= PLUGIN_CONTACTS_MAX) continue;
        had.add(r.data.address);
        const name = oneLine(r.data.name, 80), status = oneLine(r.data.status, 40), about = oneLine(r.data.about, 200);
        rows.push({ to: `${e.plugin}:${r.data.address}`, plugin: e.name, ...(name === undefined ? {} : { name }), ...(status === undefined ? {} : { status }), ...(about === undefined ? {} : { about }) });
      }
    }
    return { rows, silent };
  }

  /** The plugin `to` is an address of, for this session: undefined for anything else, a plugin's this session doesn't have included. */
  named(id: string, to: string): NamedContact | undefined {
    const asked = to.trim(), at = asked.indexOf(":");
    if (at <= 0) return undefined;
    const e = this.#serving(id).find((x) => x.plugin === asked.slice(0, at)), address = asked.slice(at + 1);
    return e === undefined || !Row.shape.address.safeParse(address).success ? undefined : { to: asked, address, plugin: e.plugin, name: e.name };
  }

  /** Hands the message to the plugin. The answer is what the sender is told; a refusal says why nothing went. */
  async send(id: string, to: string, text: string, summary?: string): Promise<{ said: string } | { refused: string }> {
    const c = this.named(id, to), e = c === undefined ? undefined : this.#serving(id).find((x) => x.plugin === c.plugin);
    if (c === undefined || e === undefined) return { refused: `No plugin of this session has the address "${to.trim()}".` };
    let given: unknown;
    try {
      given = await this.port.call(e, "send", { session: seen(e.session), address: c.address, text, ...(summary === undefined ? {} : { summary }), id: randomUUID() }, { session: id, timeoutMs: SEND_MS });
    } catch (err) {
      if (isContractError(err) && err.code === "timeout") return { refused: `${c.name} didn't answer in time: it may have taken the message for ${c.to} or not.` };
      return { refused: `The message wasn't sent: ${c.name} couldn't take it${err instanceof ContractError ? ` (${oneLine(err.message, 200) ?? err.code})` : ""}.` };
    }
    const a = Answer.safeParse(given ?? {}), refused = a.success ? oneLine(a.data.refused, 300) : undefined, said = a.success ? oneLine(a.data.said, 300) : undefined;
    if (!a.success) return { refused: `The message wasn't sent: ${c.name} answered nothing MOSS can read.` };
    if (a.data.refused !== undefined) return { refused: `${c.name} didn't take the message for ${c.to}${refused === undefined ? "" : `: ${JSON.stringify(refused)}`}.` };
    return { said: `Sent to ${c.to} through ${c.name}.${said === undefined ? "" : ` It says: ${JSON.stringify(said)}.`} An answer, if any, comes to you as a message of its own.` };
  }
}

/** What a plugin hears of the session that asks: the id its tools are told too (`_meta["moss/session"]`). */
const seen = (s: ContactSession) => ({ id: s.id, kind: s.kind, ...(s.bot === undefined ? {} : { bot: s.bot }) });

function nameOf(registry: Pick<PluginRegistry, "get">, plugin: string): string {
  const n = registry.get(plugin)?.name as string | { en?: string } | undefined;
  return oneLine(typeof n === "string" ? n : n?.en, 60) ?? plugin;
}

export const NO_NOTICE_OF_CONTACTS = "notifyWhenIdle is for MOSS's own bots and sessions. An answer from this one comes to you as a message of its own.";

/** The rows as a model reads them, after its own sessions': the address first, then whose it is. The plugin's words are quoted, so none starts a line. */
export function contactRowsText(c: ContactRows): string {
  const lines = c.rows.map((r) => `- ${[r.to, r.plugin, ...(r.name === undefined ? [] : [JSON.stringify(r.name)]), ...(r.status === undefined ? [] : [JSON.stringify(r.status)]), ...(r.about === undefined ? [] : [JSON.stringify(r.about)])].join(" · ")}`);
  return [
    ...(lines.length === 0 ? [] : ["Through plugins, by the address at the start of the line (SendMessage takes it as `to`):", ...lines]),
    ...c.silent.map((name) => `${name} didn't answer: whom it can reach isn't listed.`),
  ].join("\n");
}
