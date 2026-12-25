// Connecting one of the person's own apps on this Mac (`registry/connector-list.ts`' `MAC_PARTS`): one card, and on their yes
// MOSS Connect has macOS ask for the one thing it needs. The part goes on once macOS allows it, so one that is on works. That press is the only thing that makes macOS ask: a part's tools and the helper's start read what
// is allowed and say so in words. Where macOS has no question (Full Disk Access), or was told no before, its page in System Settings opens and MOSS
// looks now and then whether the person turned the switch; it turns none itself.
import { connect } from "node:net";
import { ContractError } from "../contracts/common";
import type { PluginRegistry } from "../contracts/plugin-registry";
import type { MossApprovalRequest } from "../approvals/broker";
import type { PluginHelperAccess } from "../registry/plugin-helper";
import { connectCard, type OkCardBroker } from "../registry/ok-cards";
import { CONNECTOR_ROW } from "../registry/ok-words";
import { trustedTitleName } from "../approvals/title-name";
import { wishNow, type Wish } from "../approvals/wanted-by";
import { macPart, setUpList } from "../registry/connector-list";

/** How long macOS's question may stand before MOSS stops waiting for its answer, and how long it looks after a settings page opened. */
export const ASK_MS = 10 * 60_000;
const LOOK_MS = 5_000;

export type HelperTalk = (socket: string, question: unknown, ms: number) => Promise<{ ok?: unknown; result?: unknown; error?: unknown }>;

/** One line to the helper, one line back. */
export const talkToHelper: HelperTalk = (socket, question, ms) => new Promise((resolve, reject) => {
  let heard = "";
  const c = connect(socket);
  const late = setTimeout(() => { c.destroy(); reject(new Error("it took too long")); }, ms);
  c.setEncoding("utf8");
  c.on("connect", () => c.write(`${JSON.stringify(question)}\n`));
  c.on("data", (d: string) => { heard += d; if (heard.length > 65_536) c.destroy(); });
  c.on("error", (err) => { clearTimeout(late); reject(err); });
  c.on("close", () => { clearTimeout(late); try { resolve(JSON.parse(heard) as { ok?: unknown }); } catch { reject(new Error("it gave no answer")); } });
});

export interface PartConnectDeps {
  registry: Pick<PluginRegistry, "get" | "setEnabled">;
  helper(pluginId: string): PluginHelperAccess | undefined;
  broker: OkCardBroker;
  /** This computer's name, for a card read on another device. */
  computer(): string;
  /** Has the app's picture read before its card shows. */
  picture?(plugin: string): Promise<void>;
  talk?: HelperTalk;
  pause?(ms: number): Promise<void>;
  now?(): number;
  log?(line: string): void;
}

/** How it ended: the person said no on the card, or yes and macOS allows it, or yes and macOS doesn't. */
export type PartEnd = "refused" | "connected" | "not-allowed";

/** macOS asks on that computer alone: read on a phone, the card has to say which. */
export function partCard(plugin: string, computer: string, wish: Wish | undefined): MossApprovalRequest {
  const p = macPart(plugin), name = p === undefined ? undefined : trustedTitleName({ kind: "engine" }, p.name);
  if (p === undefined || name === undefined) throw new ContractError("not_found", `${plugin} isn't one of the apps MOSS can connect`);
  return connectCard({ row: `${CONNECTOR_ROW}${p.id}`, name, does: `let your bots ${p.does}`, before: computer === "" ? p.asks : p.asks.replace("macOS asks next.", `macOS asks next, on ${computer}.`), more: `${p.about} ${p.more ?? "macOS names MOSS Connect when it asks: a part of MOSS, for this alone."}` }, wish, computer === "" ? undefined : computer);
}

export class PartConnects {
  readonly #o: PartConnectDeps;
  /** The card that waits for each part. */
  readonly #cards = new Map<string, string>();
  /** Who wants to know how it ends. */
  readonly #ends = new Set<(plugin: string, end: PartEnd, card: string | undefined) => void>();
  /** Counts the presses, so an older one stops looking when there is a newer. */
  readonly #presses = new Map<string, number>();
  #closed = false;

  constructor(o: PartConnectDeps) { this.#o = o; }
  close(): void { this.#closed = true; }
  onEnd(fn: (plugin: string, end: PartEnd, card: string | undefined) => void): () => void { this.#ends.add(fn); return () => this.#ends.delete(fn); }

  /** Raises its card, or answers the one that waits. */
  async card(plugin: string): Promise<string> {
    const waits = this.#cards.get(plugin);
    if (waits !== undefined) return waits;
    const r = this.#o.registry.get(plugin);
    // One the person sets up by hand has no card: a press on Connect leads nowhere yet, and it stays off.
    const byHand = setUpList(r === undefined ? [] : [r])[0];
    if (byHand !== undefined) throw new ContractError("refused", `${byHand.name} has to be set up first: its steps are in Settings, Plugins, ${byHand.name}.`);
    if (macPart(plugin) === undefined || r === undefined) throw new ContractError("not_found", `${plugin} isn't one of the apps MOSS can connect here`);
    await this.#o.picture?.(plugin);
    const card = await new Promise<string>((resolve, reject) => {
      this.#o.broker.request(partCard(plugin, this.#o.computer(), wishNow()), { onCard: resolve, held: true }).then((d) => {
        this.#cards.delete(plugin);
        const ended = (end: PartEnd) => this.#ended(plugin, end, d.cardId);
        if (d.by !== "card") return reject(new ContractError("refused", "its card wasn't shown"));
        if (!d.allowed) return ended("refused");
        void this.#allowed(plugin).then(async (yes) => { if (yes) await this.#o.registry.setEnabled(plugin, true); return yes; }).then((yes) => ended(yes ? "connected" : "not-allowed"), (err: unknown) => {
          this.#o.log?.(`${plugin} couldn't be connected: ${err instanceof Error ? err.message : String(err)}`);
          ended("not-allowed");
        });
      }, reject);
    });
    this.#cards.set(plugin, card);
    return card;
  }

  #ended(plugin: string, end: PartEnd, card: string | undefined): void {
    if (!this.#closed) for (const fn of [...this.#ends]) fn(plugin, end, card);
  }

  /** One question to the helper, which runs for as long as it is asked. */
  async #ask(plugin: string, op: "status" | "ask", ms: number): Promise<string> {
    const access = this.#o.helper(plugin);
    const asks = (this.#o.registry.get(plugin)?.manifest?.helper as { asks?: unknown } | undefined)?.asks;
    if (access === undefined || typeof asks !== "string") throw new Error("MOSS Connect isn't in this copy of MOSS");
    const lease = access.acquire();
    try {
      if (!(await lease.ready)) throw new Error("MOSS Connect didn't start");
      const a = await (this.#o.talk ?? talkToHelper)(access.socket, { op, service: asks }, ms);
      const state = (a.result as { state?: unknown } | undefined)?.state;
      if (a.ok !== true || typeof state !== "string") throw new Error(typeof a.error === "string" ? a.error : "MOSS Connect gave no answer");
      return state;
    } finally {
      lease.release();
    }
  }

  /** Whether macOS allows it, asked for now where it doesn't yet. */
  async #allowed(plugin: string): Promise<boolean> {
    const press = (this.#presses.get(plugin) ?? 0) + 1;
    this.#presses.set(plugin, press);
    const before = await this.#ask(plugin, "status", 60_000);
    if (before === "yes") return true;
    const said = await this.#ask(plugin, "ask", ASK_MS);
    // Its question was answered now, either way; otherwise its settings page is open. The helper isn't running while the person turns the switch:
    // macOS would ask them to quit it.
    if (said === "yes" || before === "unasked") return said === "yes";
    const now = this.#o.now ?? Date.now, until = now() + ASK_MS;
    while (now() < until) {
      await (this.#o.pause ?? Bun.sleep)(LOOK_MS);
      if (this.#closed || this.#presses.get(plugin) !== press) return false;
      if ((await this.#ask(plugin, "status", 30_000).catch(() => "no")) === "yes") return true;
    }
    return false;
  }
}
