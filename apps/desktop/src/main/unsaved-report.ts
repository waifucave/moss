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
  /** False for a program with no panels (the background host): nothing is reported, ever. */
  enabled?: boolean;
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
  /** The count the engine last took (a new connection holds none: 0). */
  #acked = 0;
  #sending = false;
  #again: "none" | "changed" | "renew" = "none";
  /** The person said yes to going on with an update (`release`): nothing is reported again on this connection. */
  #released = false;

  constructor(private readonly d: UnsavedReporterDeps) {}

  /** A connection to the engine is up: report the current state at once (and learn how often to renew). Without the engine's
   *  feature nothing is sent, now or later. */
  connected(client: UnsavedReportClient, features: readonly string[] | undefined): void {
    this.#reset();
    if (this.d.enabled === false || features?.includes(UNSAVED_HOLD_FEATURE) !== true) return;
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
    if (this.d.count() === this.#acked) return;
    void this.#send(false);
  }

  /** The person said yes to an update that would lose the work: the engine is told nothing is held, and nothing is reported
   *  again on this connection. */
  async release(): Promise<void> {
    const client = this.#client;
    this.#released = true;
    this.#cancel?.();
    this.#cancel = undefined;
    if (client === undefined || this.#acked === 0) return;
    try {
      await client.request("app.unsavedHold", { held: 0 }, REQUEST_TIMEOUT_MS);
      this.#acked = 0;
    } catch {
      this.d.log("unsaved: the engine could not be told nothing is held");
    }
  }

  /** The update that `release` was for failed or did not start: the panels are held again, and the engine is told so at once (for the
   *  other planned restarts that still must not cut them). */
  resume(): void {
    if (!this.#released) return;
    this.#released = false;
    if (this.#client !== undefined) void this.#send(true);
  }

  stop(): void {
    this.#reset();
  }

  #reset(): void {
    this.#client = undefined;
    this.#cancel?.();
    this.#cancel = undefined;
    this.#acked = 0;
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
    if (!always && held === this.#acked && this.#again === "none") {
      this.#schedule(held);
      return;
    }
    this.#sending = true;
    try {
      const r = await client.request<{ renewEveryMs?: unknown }>("app.unsavedHold", { held }, REQUEST_TIMEOUT_MS);
      if (this.#client !== client) return;
      this.#acked = held;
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

  /** The next renewal, only while something is held or the engine still holds a count to be told is gone (nothing held and the engine
   *  holding none: nothing to keep alive, and no timer, also after a failed send). */
  #schedule(held: number): void {
    this.#cancel?.();
    this.#cancel = undefined;
    if (held <= 0 && this.#acked === 0) return;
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

/** Whether an update that restarts the app or its engine may go on while a panel holds unsaved work. Nothing held: yes, no question. Else
 *  the one question; a yes is remembered (so an install that fails and goes round again never asks a second time) until nothing is held or
 *  the connection changes (`reset`); a no waits without asking again until nothing is held, and a fresh press (`fresh`) asks afresh. */
export class UpdateConsent {
  #yes = false;
  #no = false;
  /** The panels the question named when it was answered with yes: it covers these, and no other that came to hold something since. */
  #for: ReadonlySet<string> = new Set();
  constructor(private readonly d: { panels(): readonly string[]; ask(): Promise<boolean>; release(): Promise<void> }) {}

  /** Those no yes covers. One that was saved leaves the yes behind: what is begun in it later is asked about. */
  #others(): string[] {
    const held = this.d.panels();
    this.#for = new Set(held.filter((p) => this.#for.has(p)));
    return held.filter((p) => !this.#for.has(p));
  }

  /** The panels that hold something no yes covers. */
  uncovered(): number { const others = this.#others().length; return this.#yes ? others : this.d.panels().length; }

  async mayGo(): Promise<boolean> {
    const named = this.d.panels();
    if (named.length === 0) { this.reset(); this.#for = new Set(); return true; }
    if (this.#yes && this.#others().length === 0) return true;
    if (this.#no) return false;
    if (!(await this.d.ask())) { this.#yes = false; this.#no = true; return false; }
    this.#for = new Set(named);
    return this.#says();
  }

  /** The same yes once more, for an update that is still on its way after the connection changed: asked again only when another panel holds something. */
  async again(): Promise<boolean> {
    if (this.#others().length === 0) return this.#says();
    this.reset();
    return this.mayGo();
  }

  async #says(): Promise<boolean> {
    this.#yes = true;
    await this.d.release();
    return true;
  }

  /** The person pressed "Switch now" again: a no no longer stands. */
  fresh(): void { this.#no = false; }

  /** The connection changed: neither answer stands. */
  reset(): void { this.#yes = false; this.#no = false; }
}
