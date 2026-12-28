// A plugin's host half tells the same plugin's on the person's other environments something short (`elsewhere.*` of the plugin API): who holds a connection that
// one of them is enough for, where something new is. It goes over the links the environments have already, as the live view of a bot's turn does
// (`sync/live-turns.ts`): `sync.push` on the stream `plugin:<id>`.
//
// * **The bundled tree's alone,** and a plugin reaches only itself there: the plugin is the router's, never one the message names.
// * **Never kept and never sent again here.** What is told while a link is down is gone; the teller hears who took it, and a link that comes up is said, so the
//   plugin can say again what still counts.
// * **An environment whose engine is older, or where that plugin doesn't listen, refuses it** and counts as not reached.
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import type { FileDeviceRegistry } from "../devices/registry";
import type { ElsewhereEvent } from "@waifucave/moss-plugin-sdk";
import { mountSyncStreams } from "../sync/streams";
import { listenerArg, type ApiHandlers } from "./api/router";

const PREFIX = "plugin:";
/** The most one message may be, as JSON. */
export const ELSEWHERE_MAX_BYTES = 64 * 1024;
const TELL_MS = 8_000;

export interface ElsewhereLinks {
  transport: Pick<LinkTransport, "connect" | "handle" | "links" | "watch">;
  registry: Pick<FileDeviceRegistry, "get">;
}

export class Elsewhere {
  #links: ElsewhereLinks | undefined;
  readonly #offs: Unsubscribe[] = [];
  readonly #listeners = new Map<string, Set<(e: ElsewhereEvent) => void>>();
  /** The environments whose link is up, as the listeners were told. */
  readonly #up = new Set<string>();

  /** The links are there (they come up after the plugins). */
  join(links: ElsewhereLinks): void {
    this.leave();
    this.#links = links;
    this.#offs.push(mountSyncStreams(links.transport, PREFIX, { heads: () => ({}), pull: () => ({ entries: [], more: false }), push: (raw, from) => this.#take(raw, from) }));
    this.#offs.push(links.transport.watch((l) => this.#look(l.peer)));
    for (const l of links.transport.links()) this.#look(l.peer);
  }
  leave(): void {
    for (const off of this.#offs.splice(0)) off();
    this.#links = undefined;
    for (const from of [...this.#up]) { this.#up.delete(from); this.#emit({ from, up: false }); }
  }

  api(): ApiHandlers {
    return {
      "elsewhere.tell": (ctx, args) => this.#tell(ctx.pluginId, args[0], args[1]),
      "elsewhere.watch": (ctx, args) => {
        const fn = listenerArg<ElsewhereEvent>(args, 0), all = this.#listeners.get(ctx.pluginId) ?? new Set();
        this.#listeners.set(ctx.pluginId, all.add(fn));
        for (const from of this.#up) fn({ from, up: true });
        return () => { all.delete(fn); if (all.size === 0 && this.#listeners.get(ctx.pluginId) === all) this.#listeners.delete(ctx.pluginId); };
      },
    };
  }

  #emit(e: ElsewhereEvent, plugin?: string): void {
    for (const [id, all] of this.#listeners) if (plugin === undefined || id === plugin) for (const fn of all) fn(e);
  }
  #look(peer: string): void {
    const up = this.#isEnvironment(peer) && this.#links!.transport.links().some((l) => l.peer === peer && l.up);
    if (up === this.#up.has(peer)) return;
    if (up) this.#up.add(peer); else this.#up.delete(peer);
    this.#emit({ from: peer, up });
  }

  /** The environments that took it. */
  async #tell(plugin: string, says: unknown, to: unknown): Promise<string[]> {
    let text: string | undefined;
    try { text = JSON.stringify(says); } catch { /* not JSON: refused below */ }
    if (text === undefined) throw new ContractError("invalid", "what a plugin tells itself elsewhere is JSON");
    if (new TextEncoder().encode(text).length > ELSEWHERE_MAX_BYTES) throw new ContractError("invalid", `what a plugin tells itself elsewhere is at most ${ELSEWHERE_MAX_BYTES} bytes`);
    if (to !== undefined && to !== null && typeof to !== "string") throw new ContractError("invalid", "one environment is named as the event named it");
    const links = this.#links;
    if (links === undefined) return [];
    const took = await Promise.all([...this.#up].filter((peer) => typeof to !== "string" || peer === to).map(async (peer) => {
      const signal = AbortSignal.timeout(TELL_MS);
      try {
        const link = await links.transport.connect(peer, { signal });
        const r = await link.request<{ ok?: unknown } | undefined>("sync.push", { stream: `${PREFIX}${plugin}`, says: JSON.parse(text) as unknown }, { signal });
        return r?.ok === true ? [peer] : [];
      } catch { return []; }
    }));
    return took.flat();
  }

  #take(raw: Record<string, unknown>, from: string): { ok: boolean } {
    if (!this.#isEnvironment(from)) throw new ContractError("refused", "only a paired environment tells a plugin here something");
    const plugin = String(raw["stream"]).slice(PREFIX.length);
    if (raw["says"] === undefined || new TextEncoder().encode(JSON.stringify(raw["says"])).length > ELSEWHERE_MAX_BYTES) throw new ContractError("invalid", "sync.push: bad params");
    if (!this.#listeners.has(plugin)) return { ok: false };
    // (Its link is up, whichever of the two is heard of first.)
    this.#look(from);
    this.#emit({ from, says: raw["says"] }, plugin);
    return { ok: true };
  }

  #isEnvironment(id: string): boolean {
    const d = this.#links?.registry.get(id);
    return d !== undefined && d.runsCore === true && d.revokedAt === undefined;
  }
}
