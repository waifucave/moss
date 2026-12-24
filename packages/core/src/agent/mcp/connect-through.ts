// One press leads through: "Connect" on a connector MOSS knows by itself (`plugin.install` with `connect`), the person's yes on its OK card, and
// then its maker's sign-in opens in their browser by itself, since that is what they pressed. Once, and only right after that yes: a server that
// asks later, or asks again, waits for "Sign in" as any other. Nothing is written down: after a restart the button is there.
import { RUNNING_STATES } from "../../contracts/plugin-registry";
import type { PluginState } from "@waifucave/moss-protocol";

/** How long after the yes the server's asking still belongs to the press. */
export const CONNECT_THROUGH_MS = 2 * 60_000;

export interface ConnectThroughDeps {
  /** Starts the sign-in and opens its page in the person's browser; rejects with a sentence. */
  signIn(pluginId: string, server: string): Promise<void>;
  /** The page couldn't be opened, or the sign-in not started: why, for the card whose yes it followed. */
  failed(card: string, why: string): void;
  now?(): number;
}

export class ConnectThrough {
  /** The plugins "Connect" was pressed for: their OK card, and the time of the yes once it is there. */
  readonly #pressed = new Map<string, { card: string; yes?: number }>();
  readonly #o: ConnectThroughDeps;

  constructor(o: ConnectThroughDeps) {
    this.#o = o;
  }

  /** "Connect" was pressed for this one, and its OK card is up. */
  pressed(pluginId: string, card: string): void {
    this.#pressed.set(pluginId, { card });
  }

  /** The plugin's state now: the yes starts the time, a no or its going ends it. */
  state(pluginId: string, state: PluginState | "removed"): void {
    const p = this.#pressed.get(pluginId);
    if (p === undefined || state === "found") return;
    if (!RUNNING_STATES.has(state as PluginState)) this.#pressed.delete(pluginId);
    else p.yes ??= this.#now();
  }

  /** Its server asks for a sign-in now. */
  asks(pluginId: string, server: string): void {
    const p = this.#pressed.get(pluginId);
    if (p?.yes === undefined) return;
    this.#pressed.delete(pluginId);
    if (this.#now() - p.yes > CONNECT_THROUGH_MS) return;
    void this.#o.signIn(pluginId, server).catch((err: unknown) => this.#o.failed(p.card, err instanceof Error ? err.message : "The sign-in couldn't start."));
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
}
