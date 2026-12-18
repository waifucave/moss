// The app tells the engine whether a panel holds unsaved work (`app.unsavedHold`, packages/protocol/src/app.ts), so the update
// gate counts it as one more busy reason and no planned restart cuts an edit. Only the COUNT goes: the names of the files stay
// here (`unsavedPanels()` draws the one sentence the person reads), so a name is in no engine log, no crash report and on no
// other computer.
//
// It runs in the app's MAIN process, never a window: a hidden window's timers are slowed and would let the hold lapse. It
// sends on every change of the count, at once on every (re)connect, and again every `renewEveryMs` (the engine's answer) while
// something is held. The hold is the connection's: a closed connection drops it engine-side, and a reconnect says it again.
//
// Cross-version: it calls only when the engine's hello listed `UNSAVED_HOLD_FEATURE` (an older engine is never sent the call,
// and a refusal is ignored); an older app sends nothing, which holds nothing.
import { UNSAVED_HOLD_FEATURE } from "@waifucave/moss-protocol";
import { CLIENT_ERR } from "./protocol/client";

/** The renewal's wait when the engine's answer carries none that makes sense. */
const DEFAULT_RENEW_MS = 10_000;
const REQUEST_TIMEOUT_MS = 5_000;

export interface UnsavedReportClient {
  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
}

export interface UnsavedReporterDeps {
  /** How many panels hold unsaved work now (every window). */
  count(): number;
  /** Runs `fn` after `ms`; the returned function cancels it. */
  after(ms: number, fn: () => void): () => void;
  log(line: string): void;
}

export class UnsavedReporter {
  #client: UnsavedReportClient | undefined;
  #renewMs = DEFAULT_RENEW_MS;
  #cancel: (() => void) | undefined;
  #lastSent: number | undefined;
  #sending = false;
  #again: "none" | "changed" | "renew" = "none";
  /** The person said yes to going on with an update (`release`): nothing is reported again on this connection. */
  #released = false;

  constructor(private readonly d: UnsavedReporterDeps) {}

  /** A connection to the engine is up: report the current state at once (and learn how often to renew). Without the engine's
   *  feature nothing is sent, now or later. */
  connected(client: UnsavedReportClient, features: readonly string[] | undefined): void {
    this.#reset();
    if (features?.includes(UNSAVED_HOLD_FEATURE) !== true) return;
    this.#client = client;
    void this.#send(true);
  }

  /** The connection is gone (the engine drops its hold with it). */
  disconnected(): void {
    this.#reset();
  }

  /** The count may have changed: the new value goes at once. */
  changed(): void {
    if (this.#client === undefined || this.#released) return;
    if (this.d.count() === this.#lastSent) return;
    void this.#send(false);
  }

  /** The person said yes to an update that would lose the work: the engine is told nothing is held, and nothing is reported
   *  again on this connection. */
  async release(): Promise<void> {
    const client = this.#client;
    this.#released = true;
    this.#cancel?.();
    this.#cancel = undefined;
    if (client === undefined || this.#lastSent === 0) return;
    try {
      await client.request("app.unsavedHold", { held: 0 }, REQUEST_TIMEOUT_MS);
      this.#lastSent = 0;
    } catch {
      this.d.log("unsaved: the engine could not be told nothing is held");
    }
  }

  stop(): void {
    this.#reset();
  }

  #reset(): void {
    this.#client = undefined;
    this.#cancel?.();
    this.#cancel = undefined;
    this.#lastSent = undefined;
    this.#sending = false;
    this.#again = "none";
    this.#released = false;
    this.#renewMs = DEFAULT_RENEW_MS;
  }

  async #send(always: boolean): Promise<void> {
    const client = this.#client;
    if (client === undefined || this.#released) return;
    if (this.#sending) {
      this.#again = this.#again === "none" ? "changed" : this.#again;
      return;
    }
    const held = this.d.count();
    if (!always && held === this.#lastSent && this.#again === "none") {
      this.#schedule(held);
      return;
    }
    this.#sending = true;
    try {
      const r = await client.request<{ renewEveryMs?: unknown }>("app.unsavedHold", { held }, REQUEST_TIMEOUT_MS);
      if (this.#client !== client) return;
      this.#lastSent = held;
      if (typeof r?.renewEveryMs === "number" && Number.isFinite(r.renewEveryMs) && r.renewEveryMs >= 1000 && r.renewEveryMs <= 600_000) this.#renewMs = r.renewEveryMs;
    } catch (err) {
      if (this.#client !== client) return;
      // An engine that answers with an error (it doesn't know the call, or this connection may not make it) is ignored for this connection;
      // a timeout or a lost connection is tried again at the next renewal.
      if (refused(err)) {
        this.d.log("unsaved: the engine does not take the report; not sent on this connection");
        this.#client = undefined;
        return;
      }
      this.d.log("unsaved: the report did not reach the engine; trying again");
      this.#lastSent = undefined;
    } finally {
      if (this.#client === client) this.#sending = false;
    }
    if (this.#client !== client || this.#released) return;
    // A change that came while this was in flight goes now.
    if (this.#again !== "none") {
      this.#again = "none";
      void this.#send(false);
      return;
    }
    this.#schedule(this.d.count());
  }

  /** The next renewal, only while something is held (nothing held: nothing to keep alive, and no timer). */
  #schedule(held: number): void {
    this.#cancel?.();
    this.#cancel = undefined;
    if (held <= 0 && this.#lastSent === 0) return;
    if (this.#client === undefined || this.#released) return;
    this.#cancel = this.d.after(this.#renewMs, () => {
      this.#cancel = undefined;
      void this.#send(true);
    });
  }
}

/** Whether a failed call is the engine's own answer (it doesn't serve the call, or says no to this connection): any error answer
 *  but the client's own `closed` and `timeout`, which are bad moments and tried again. */
function refused(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "number" && code !== CLIENT_ERR.CLOSED && code !== CLIENT_ERR.TIMEOUT;
}

/** The engine's idle verdict with this app's own unsaved panels added (a count, no name): an idle install never asks, so a panel that holds
 *  is busy, also for an engine that doesn't count it itself (an older one, or one in the 2 s before the report lands). */
export function withLocalUnsaved(status: { idle: boolean; busy: string[] }, panels: number): { idle: boolean; busy: string[] } {
  if (panels <= 0) return status;
  const busy = status.busy.some((b) => b.startsWith("unsaved:")) ? status.busy : [...status.busy, `unsaved:${panels}`];
  return { idle: false, busy };
}
