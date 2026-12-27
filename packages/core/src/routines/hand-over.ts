// A bot's routines live on the person's main environment (the owner, 2026-12-27: "bots routines should probably run on their main [environment]"). One that lies on
// another, made there before or left when the person picked another main one, goes to it once (`link.routines`):
//
// * **Set aside first.** The environment that holds it stops running it, writes that down with a copy of its file, and only then sends it. A stop anywhere after
//   that means a run may be missed, and the bot is told where it ends up; it never runs in two places.
// * **Taken by its id, once.** The main one writes it with its runs, its last times and what is owed, and answers. Asked again it answers the same and changes nothing.
//   Then the first lets go; the copy stays as a backup (`<state>/moved/<id>.md`). When the main one never comes back and another is picked, it goes there.
// * **Where it can't go it stays.** A main one whose MOSS doesn't know this is asked nothing, one that can't take it says so, and the routine runs on where it is.
// * **One with a webhook stays.** The service that calls it has its address and its key, and the key never leaves the environment's credential store.
// * **Off is not another choice.** This follows the main one the person chose, not the one that runs the bots while that is off.
// * Taken, and asked, only between environments of the person's own group: `peerComputer`, the check the library's files have.
import { DEVICES_METHODS, LINK_FEATURE_ROUTINES, type HandedRoutine } from "@waifucave/moss-protocol";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { Clock, TimerHandle } from "../contracts/clock";
import type { LinkTransport } from "../contracts/link-transport";
import type { FileDeviceRegistry } from "../devices/registry";
import { deviceOfComputer, peerComputer } from "../links/bot-relay";
import type { RoutineEngine } from "./engine";

const LINK = DEVICES_METHODS.linkRoutines;
type Registry = Pick<FileDeviceRegistry, "get" | "list">;
export type HandCall = (computer: string, ask: { take: HandedRoutine } | { has: { id: string; at: number } }) => Promise<{ yes: boolean }>;

/** How long after a routine couldn't go it is offered again; one that was sent and not answered for, sooner, since it runs nowhere here; and how soon after
 *  something changed the look is. */
export const HAND_AGAIN_MS = 10 * 60_000, ASIDE_AGAIN_MS = 60_000;
const SOON_MS = 2_000;

export interface HandOverDeps {
  engine: Pick<RoutineEngine, "toHand" | "setAside" | "aside" | "sentAside" | "letGo" | "bringBack" | "watch">;
  clock: Pick<Clock, "now" | "setTimeout" | "clearTimeout">;
  self(): string;
  /** The main environment the person chose; undefined while none is known. */
  main(): string | undefined;
  /** Whether an environment can be asked now, and its MOSS knows this. */
  knows(computer: string): boolean;
  /** Whether it was one of the person's and isn't any more. */
  out(computer: string): boolean;
  ask: HandCall;
  log?(line: string): void;
}

const same = (a: string | undefined, b: string | undefined): boolean => a !== undefined && b !== undefined && a.toLowerCase() === b.toLowerCase();

export class RoutineHandOver {
  readonly #o: HandOverDeps;
  readonly #off: Unsubscribe;
  #timer: TimerHandle | undefined;
  #busy = false;
  #again = false;
  #closed = false;
  /** Which the main one couldn't take, and until when it isn't offered them again: whatever else changes meanwhile, those run on undisturbed. */
  readonly #refused = new Map<string, { main: string; until: number }>();

  constructor(o: HandOverDeps) {
    this.#o = o;
    this.#off = o.engine.watch(() => this.soon());
    this.soon();
  }

  close(): void {
    this.#closed = true;
    this.#off();
    if (this.#timer !== undefined) this.#o.clock.clearTimeout(this.#timer);
  }

  /** Something changed: a link is up, another main one was picked, a routine came or its run ended. */
  soon(ms = SOON_MS): void {
    if (this.#closed || this.#busy) { this.#again = true; return; }
    if (this.#timer !== undefined) this.#o.clock.clearTimeout(this.#timer);
    this.#timer = this.#o.clock.setTimeout(() => { this.#timer = undefined; void this.look(); }, ms);
  }

  async look(): Promise<void> {
    if (this.#closed || this.#busy) return;
    this.#busy = true;
    this.#again = false;
    let left = false;
    try { left = await this.#hand(); }
    catch (err) { left = true; this.#o.log?.(`routines: not handed over: ${err instanceof Error ? err.message : String(err)}`); }
    finally { this.#busy = false; }
    // (What this itself changed asks for a look too: one that couldn't go isn't offered at once again.)
    if (left) this.soon(this.#o.engine.aside().length > 0 ? ASIDE_AGAIN_MS : HAND_AGAIN_MS); else if (this.#again) this.soon();
  }

  /** True: something is left that is looked at again by itself. */
  async #hand(): Promise<boolean> {
    const { engine, ask } = this.#o, main = this.#o.main();
    if (main === undefined) return false;
    let left = false;
    // What was set aside and not answered for: whether it arrived is asked where it was sent, before anything else is done with it.
    for (const a of engine.aside()) {
      if (a.to !== undefined && !this.#o.out(a.to)) {
        // Another one is the main now and the one it was sent to stays away (its computer may be gone): it isn't kept back for that one for ever. Should that
        // one have taken it after all, it hands it over when it is back, and there is one again.
        if (!this.#o.knows(a.to)) {
          if (same(main, a.to) || this.#o.clock.now() - a.at < HAND_AGAIN_MS) { left = true; continue; }
          await this.#on(main, a.id);
          continue;
        }
        const { yes } = await ask(a.to, { has: { id: a.id, at: a.at } });
        if (yes) { await engine.letGo(a.id); continue; }
      }
      left = !(await this.#on(main, a.id)) || left;
    }
    if (same(main, this.#o.self())) return left;
    const held = (id: string): boolean => { const r = this.#refused.get(id); return r !== undefined && r.main === main && this.#o.clock.now() < r.until; };
    const all = engine.toHand(), ids = all.filter((id) => !held(id));
    if (ids.length < all.length) left = true;
    if (ids.length === 0) return left;
    if (!this.#o.knows(main)) return true;
    for (const id of ids) {
      if (!(await engine.setAside(id))) { left = true; continue; }
      left = !(await this.#send(main, id)) || left;
    }
    return left;
  }

  /** One that was set aside goes on to the main one, or runs here again where this is it or that can't be asked. */
  async #on(main: string, id: string): Promise<boolean> {
    if (!same(main, this.#o.self()) && this.#o.knows(main)) return this.#send(main, id);
    await this.#o.engine.bringBack(id);
    return same(main, this.#o.self());
  }

  async #send(main: string, id: string): Promise<boolean> {
    const { engine } = this.#o, routine = engine.sentAside(id, main);
    if (routine === undefined) return true;
    const { yes } = await this.#o.ask(main, { take: routine });
    if (yes) { await engine.letGo(id); this.#o.log?.(`routines: ${id} went to ${main}, the main environment`); return true; }
    // It can't take it: it runs on here.
    this.#refused.set(id, { main, until: this.#o.clock.now() + HAND_AGAIN_MS });
    await engine.bringBack(id);
    return false;
  }
}

/** Asks another environment. */
export function askRoutines(o: { transport: Pick<LinkTransport, "connect">; registry: Registry; self(): string }): HandCall {
  return async (computer, ask) => {
    const device = deviceOfComputer(o.registry, computer);
    if (device === undefined) throw new ContractError("computer_offline", `${computer} can't be reached`);
    const link = await o.transport.connect(device);
    return LINK.result.parse(await link.request(LINK.name, { computer: o.self(), ...ask }, { timeoutMs: 60_000 }));
  };
}

/** Answers one. */
export function answerRoutines(o: { transport: Pick<LinkTransport, "handle">; registry: Registry; engine: Pick<RoutineEngine, "take" | "took">; /** Whether this is the main one, as this one knows it. */ isMain(): boolean }): Unsubscribe {
  return o.transport.handle(LINK.name, async (raw, from) => {
    const p = LINK.params.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "not a routine to hand over");
    peerComputer(o.registry, from, p.data.computer, raw);
    if (p.data.has !== undefined) return { yes: o.engine.took(p.data.has) };
    return { yes: p.data.take !== undefined && o.isMain() && await o.engine.take(p.data.take) };
  });
}

/** Whether a computer's link is up and its MOSS takes routines. */
export function knowsRoutines(o: { transport: Pick<LinkTransport, "links">; registry: Registry }): (computer: string) => boolean {
  return (computer) => {
    const device = deviceOfComputer(o.registry, computer);
    return device !== undefined && o.transport.links().some((l) => l.up && l.peer === device && (l.features ?? []).includes(LINK_FEATURE_ROUTINES));
  };
}
