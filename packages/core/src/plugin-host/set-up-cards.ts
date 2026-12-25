// A service that takes only an app or a token of the person's own (`registry/connector-list.ts`' `SET_UP`: Google, GitHub, Slack), proposed by a bot or a
// session: one small card, "Set up Google?". Its yes turns nothing on and opens the service's page in Settings, where the steps are
// (`app.show`). A yes on a phone opens nothing: the card says where the steps are. Whoever proposed it is told once the service is really connected (`Suggestions.ready`).
import { ContractError } from "../contracts/common";
import type { PluginRegistry } from "../contracts/plugin-registry";
import type { MossApprovalRequest } from "../approvals/broker";
import { setUpCard, type OkCardBroker } from "../registry/ok-cards";
import { CONNECTOR_ROW } from "../registry/ok-words";
import { trustedTitleName } from "../approvals/title-name";
import { wishNow, type Wish } from "../approvals/wanted-by";
import { setUpList } from "../registry/connector-list";

/** The person's answer, whether it was given on this computer, and the conversation the card came from. */
export interface SetUpAnswer { yes: boolean; here: boolean; session?: string }

export interface SetUpCardsDeps {
  registry: Pick<PluginRegistry, "get">;
  broker: OkCardBroker;
  /** This computer's name: where its steps are, for a card read on another device. */
  computer(): string;
}

export function setUpCardOf(p: { id: string; name: string; about: string; asks: string; plugin: string }, computer: string, wish: Wish | undefined): MossApprovalRequest {
  const name = trustedTitleName({ kind: "engine" }, p.name);
  if (name === undefined) throw new ContractError("not_found", `${p.plugin} isn't one of the services MOSS sets up`);
  return setUpCard({ row: `${CONNECTOR_ROW}${p.id}`, name, about: p.about, asks: p.asks, computer }, wish);
}

export class SetUpCards {
  readonly #o: SetUpCardsDeps;
  /** The card that waits for each service. */
  readonly #cards = new Map<string, string>();
  readonly #ends = new Set<(plugin: string, a: SetUpAnswer) => void>();
  constructor(o: SetUpCardsDeps) { this.#o = o; }
  onEnd(fn: (plugin: string, a: SetUpAnswer) => void): () => void { this.#ends.add(fn); return () => this.#ends.delete(fn); }

  /** Raises its card, or answers the one that waits. */
  async card(plugin: string): Promise<string> {
    const waits = this.#cards.get(plugin);
    if (waits !== undefined) return waits;
    const r = this.#o.registry.get(plugin), p = setUpList(r === undefined ? [] : [r])[0];
    if (p === undefined) throw new ContractError("not_found", `${plugin} isn't one of the services MOSS sets up`);
    const wish = wishNow();
    const card = await new Promise<string>((resolve, reject) => {
      this.#o.broker.request(setUpCardOf(p, this.#o.computer(), wish), { onCard: resolve, held: true }).then((d) => {
        this.#cards.delete(plugin);
        if (d.by !== "card") return reject(new ContractError("refused", "its card wasn't shown"));
        for (const fn of [...this.#ends]) fn(plugin, { yes: d.allowed, here: d.elsewhere !== true, ...(wish?.session === undefined ? {} : { session: wish.session }) });
      }, reject);
    });
    this.#cards.set(plugin, card);
    return card;
  }
}
