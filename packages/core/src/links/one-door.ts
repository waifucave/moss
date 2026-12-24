// The one door between the person's environments (the owner's rulings of 2026-12-23 and 24: one engine, no second way beside it). A call from an app, a
// phone or a page names a thing; where that thing lives is looked up here, and only here:
//
// * **It lives here**, or the call is about this device: its handler runs.
// * **It lives on another of the person's environments**: the call goes there as it is, and that environment's own handler runs it, with that
//   environment's checks (`actHere`, sessions/kept-there.ts). The handler here never runs, and doesn't know.
// * **It is a list**: every environment that can be asked now is asked for its own, and the answers are one list (`JOINED`). The others are named in
//   it (`away`), so what is missing is said, never left out in silence.
//
// Which calls those are is said once, in the protocol (`LIVES`, packages/protocol/src/lives.ts): a new call needs a line there, and
// nothing here; a new list, how two answers of it are joined.
// Only the person's own call is carried: a plugin's, a bot's or a paired computer's runs here, under its own rules.
import { carried, MOSS_METHODS, SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { z } from "zod";
import { OlderPlace } from "../agents/older-place";
import { ContractError } from "../contracts/common";
import { toMethodError } from "../rpc/handler";
import { isPhoneCaller, requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { offersFromThere } from "../sessions/composer-offers";
import type { KeptAct, KeptThere } from "../sessions/kept-there";

const M = SESSIONS_METHODS;
type User = Extract<Caller, { kind: "user" }>;
type There = Pick<KeptThere, "acts" | "act" | "settled" | "others" | "linked">;

export interface OneDoorOptions {
  /** Which of the person's environments keeps a session, once the sessions are up. */
  there(): There | undefined;
  phoneMay?: PhoneMay;
  /** Whether a bot's routine runs here (routines/engine.ts). */
  routineHere?(id: string): boolean;
  /** Where the routines each environment last listed are kept, so they are shown while it is off (spec §8.5). */
  routines?: { read(): unknown; write(lists: Record<string, unknown[]>): void };
  /** How long an environment is waited for in a list. */
  listMs?: number;
  log?(line: string): void;
}

/** An environment whose link is up and that doesn't answer in this time is named as away: a list is looked at while a person waits. */
const LIST_MS = 5_000;

type Routine = z.output<typeof M.routineList.result>["routines"][number];
type Hit = { session: string; at: number };
/** One list of an answer from here and those from the others, each with its environment. */
const JOINED: Readonly<Record<string, (here: unknown, there: readonly { computer: string; answer: unknown }[], params: unknown) => Record<string, unknown>>> = {
  [M.routineList.name]: (here, there) => {
    // The same file on two environments: each has the routine, and one of them runs it.
    const by = new Map<string, Routine>();
    for (const r of [here, ...there.map((t) => t.answer)].flatMap((a) => (a as { routines: Routine[] }).routines)) { const had = by.get(r.id); if (had === undefined || (had.state === "duplicate" && r.state !== "duplicate")) by.set(r.id, r); }
    return { routines: [...by.values()] };
  },
  [M.sessionSearch.name]: (here, there, params) => {
    const all = [here, ...there.map((t) => t.answer)] as { hits: Hit[]; reading: boolean; cut: boolean }[];
    // A session said by two, by its own environment and by a copy: the newest message found.
    const by = new Map<string, Hit>();
    for (const h of all.flatMap((a) => a.hits)) { const had = by.get(h.session); if (had === undefined || h.at > had.at) by.set(h.session, h); }
    // (The previous app's sessions are read on the environment they are on: this one's alone.)
    return { ...(here as object), hits: [...by.values()].sort((a, b) => b.at - a.at).slice(0, (params as { limit?: number }).limit ?? 30), reading: all.some((a) => a.reading), cut: all.some((a) => a.cut) };
  },
};

/** What is shown here of an answer from there, where the two differ by where the person sits. */
const SHOWN: Readonly<Record<string, (answer: unknown, caller: User, phoneMay: PhoneMay | undefined) => unknown>> = {
  // Its pictures and files go there from here.
  [M.sessionComposerOffers.name]: offersFromThere,
  // Its sign-in runs in that environment's browser, which a press here can't open: it stands as waiting, with no button.
  [M.sessionConnectors.name]: (answer) => {
    const read = answer as { items?: { canSignIn?: true }[] };
    return read.items === undefined ? read : { ...read, items: read.items.map(({ canSignIn: _there, ...item }) => item) };
  },
};

export class OneDoor {
  constructor(private readonly o: OneDoorOptions) {}

  /** The routines each environment last listed. */
  #last: Record<string, Routine[]> | undefined;
  #routines(): Record<string, Routine[]> {
    if (this.#last !== undefined) return this.#last;
    // (A file that can't be read is as none: the next answer writes it anew.)
    try { return this.#last = Lists.parse(this.o.routines?.read() ?? {}); } catch { return this.#last = {}; }
  }

  /** `here` runs the call's own handler on this environment. */
  async through(method: string, params: unknown, caller: Caller, here: () => Promise<unknown> | unknown): Promise<unknown> {
    const lives = caller.kind === "user" ? carried(method) : undefined, there = this.o.there();
    if (caller.kind !== "user" || lives === undefined || there === undefined) return here();
    if (lives.all === true) return this.#all(there, method, params, caller, here);
    const id = (params as Record<string, unknown> | undefined)?.[lives.key];
    const keeper = typeof id !== "string" ? undefined : lives.of === "routine" ? await this.#routineAt(there, id) : await this.#sessionAt(there, id);
    if (keeper === undefined) return here();
    try {
      // A phone is told what it may do by its own pages; that environment holds it to the same.
      if (lives.paired !== undefined) requirePairedPhone(caller, this.o.phoneMay, lives.paired);
      const answer = await there.act(keeper, asked(method, params, caller), lives.of);
      return SHOWN[method]?.(answer, caller, this.o.phoneMay) ?? answer;
    } catch (err) {
      // Away or older: what is known here. A refusal is that environment's answer, and stands.
      const older = err instanceof OlderPlace;
      if ((lives.elseHere === true && (older || !(err instanceof ContractError && err.code === "refused"))) || (lives.older !== undefined && older)) return here();
      throw toMethodError(err);
    }
  }

  async #sessionAt(there: There, id: string): Promise<string | undefined> {
    // (One that is being handed over this moment: where it is afterwards.)
    await there.settled(id);
    return there.acts(id);
  }

  /** A routine isn't told to the others: the environments are asked for theirs, once for one nobody has named yet. */
  async #routineAt(there: There, id: string): Promise<string | undefined> {
    if (this.o.routineHere?.(id) !== false) return undefined;
    const at = () => there.others().find((c) => this.#routines()[c]?.some((r) => r.id === id && r.state !== "duplicate"));
    if (at() === undefined) await this.#others(there, { method: M.routineList.name, params: {} });
    return at();
  }

  async #all(there: There, method: string, params: unknown, caller: User, here: () => Promise<unknown> | unknown): Promise<unknown> {
    // (The whole list of routines, whichever bot is asked about: it is what is kept.)
    const routines = method === M.routineList.name, call = asked(method, routines ? {} : params, caller);
    const [own, others] = await Promise.all([here(), this.#others(there, call)]);
    if (routines) {
      const bot = (params as { bot?: string } | undefined)?.bot, lists = this.#routines();
      others.answers = there.others().map((computer) => ({ computer, answer: { routines: (lists[computer] ?? []).filter((r) => bot === undefined || r.bot === bot) } }));
    }
    return { ...JOINED[method]!(own, others.answers, params), ...(others.away.length === 0 ? {} : { away: others.away }) };
  }

  #keep(there: There, computer: string, routines: Routine[]): void {
    const lists = this.#routines(), known = new Set(there.others());
    if (JSON.stringify(lists[computer]) === JSON.stringify(routines)) return;
    this.#last = { ...Object.fromEntries(Object.entries(lists).filter(([c]) => known.has(c))), [computer]: routines };
    try { this.o.routines?.write(this.#last); } catch (err) { this.o.log?.(`[links] the routines of ${computer} weren't kept: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`); }
  }

  /** What each of the other environments answers, and those that can't be asked now. */
  async #others(there: There, call: KeptAct): Promise<{ answers: { computer: string; answer: unknown }[]; away: string[] }> {
    const answers: { computer: string; answer: unknown }[] = [], away: string[] = [], read = MOSS_METHODS.get(call.method)!.result;
    await Promise.all(there.others().map(async (computer) => {
      let late: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!there.linked(computer)) throw new Error("no link");
        const answer = read.parse(await Promise.race([there.act(computer, call), new Promise((_, no) => { late = setTimeout(() => no(new Error("no answer in time")), this.o.listMs ?? LIST_MS); })]));
        answers.push({ computer, answer });
        if (call.method === M.routineList.name) this.#keep(there, computer, (answer as { routines: Routine[] }).routines);
      } catch (err) {
        away.push(computer);
        if (there.linked(computer)) this.o.log?.(`[links] ${call.method} of ${computer}: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`);
      } finally { clearTimeout(late); }
    }));
    return { answers, away: away.sort() };
  }
}

const Lists = z.record(z.string(), M.routineList.result.shape.routines);
const asked = (method: string, params: unknown, caller: User): KeptAct => ({ method, params: (params ?? {}) as Record<string, unknown>, ...(isPhoneCaller(caller) ? { phone: true as const } : {}) });
