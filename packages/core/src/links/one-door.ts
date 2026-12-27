// The one door between the person's environments (the owner's rulings of 2026-12-23 and 24: one engine, no second way beside it). A call from an app, a
// phone or a page names a thing; where that thing lives is looked up here, and only here:
//
// * **It lives here**, or the call is about this device: its handler runs.
// * **It lives on another of the person's environments**: the call goes there as it is, and that environment's own handler runs it, with that
//   environment's checks (`actHere`, sessions/kept-there.ts). The handler here never runs, and doesn't know.
// * **It is of the library's kept files**: they lie on the main environment, so the call goes there.
// * **It is a list**: every environment that can be asked now is asked for its own, and the answers are one list (`JOINED`). The others are named in
//   it (`away`), so what is missing is said, never left out in silence.
//
// Which calls those are is said once, in the protocol (`LIVES`, packages/protocol/src/lives.ts): a new call needs a line there, and
// nothing here; a new list, how two answers of it are joined.
// Only the person's own call is carried: a plugin's, a bot's or a paired computer's runs here, under its own rules.
import { AGENTS_METHODS, carried, LIVES, MOSS_METHODS, SESSIONS_METHODS, type Caller } from "@waifucave/moss-protocol";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { OlderPlace } from "../agents/older-place";
import { startedId } from "../agents/started-id";
import { ContractError } from "../contracts/common";
import { toMethodError, type MethodContext } from "../rpc/handler";
import { InOrder, standing, type Goes } from "./in-order";
import { isPhoneCaller, requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { offersFromThere } from "../sessions/composer-offers";
import type { KeptAct, KeptThere } from "../sessions/kept-there";

const M = SESSIONS_METHODS, A = AGENTS_METHODS;
type User = Extract<Caller, { kind: "user" }>;
/** What the engine says of a start it makes for an agent, and whether a call was made in MOSS Code's window (`MethodContext`). */
type With = Pick<MethodContext, "by" | "named" | "window" | "pages">;
type There = Pick<KeptThere, "acts" | "act" | "settled" | "others" | "linked"> & Partial<Pick<KeptThere, "botAt" | "runsBot">>;

export interface OneDoorOptions {
  /** Which of the person's environments keeps a session, once the sessions are up. */
  there(): There | undefined;
  phoneMay?: PhoneMay;
  /** Whether this environment lists a session. */
  listed?(id: string): boolean;
  /** The other environment that is the main one, where the library's files lie; undefined when it is this one. */
  library?(): string | undefined;
  /** Whether a bot's routine runs here (routines/engine.ts). */
  routineHere?(id: string): boolean;
  /** The environment a word names: its name, or its device's id. */
  environment?(word: string): string | undefined;
  /** The other environment a project's main agent is on (projects/service.ts). */
  projectAt?(id: string): string | undefined;
  /** Where a call about a session goes, where that isn't simply the environment that keeps it (`keeper`). */
  where?: Readonly<Record<string, (id: string, keeper: string | undefined) => string | undefined>>;
  /** What this environment says with a call that goes to another. */
  along?: Readonly<Record<string, (caller: User) => Record<string, unknown>>>;
  /** What is left to do here once a call was done on `computer`; what it returns is the answer then. */
  done?: Readonly<Record<string, (d: { computer: string; params: Record<string, unknown>; answer: unknown; caller: User } & With) => Promise<unknown> | unknown>>;
  /** Where the routines each environment last listed are kept, so they are shown while it is off (spec §8.5). */
  routines?: { read(): unknown; write(lists: LastLists): void };
  /** A call that was sent to `computer` wasn't done there. */
  failed?: Readonly<Record<string, (d: { computer: string; params: Record<string, unknown> }) => void>>;
  /** How long an environment is waited for in a list. */
  listMs?: number;
  log?(line: string): void;
}

const UNHEARD_MAX = 50;
/** An environment whose link is up and that doesn't answer in this time is named as away: a list is looked at while a person waits. */
const LIST_MS = 5_000;

type Routine = z.output<typeof M.routineList.result>["routines"][number];
type CodeRoutine = z.output<typeof A.codeRoutineList.result>["routines"][number];
/** Lists of routines, by the call that reads them and the environment they are of: what each last said. */
export interface LastLists { [method: string]: { [computer: string]: { id: string }[] } }
/** The lists that are kept, each with how a routine is shown while its environment is away. */
const KEPT: Readonly<Record<string, { shape: z.ZodType<{ id: string }[]>; away(r: { id: string }): { id: string } }>> = {
  [M.routineList.name]: { shape: M.routineList.result.shape.routines, away: (r) => r },
  // (When it runs next, and what runs now, isn't known.)
  [A.codeRoutineList.name]: { shape: A.codeRoutineList.result.shape.routines, away: (r) => { const { nextRunAt: _next, running: _running, needsYou: _needs, ...rest } = r as CodeRoutine; return { ...rest, offline: true }; } },
};
type Hit = { session: string; at: number };
/** One list of an answer from here and those from the others, each with its environment. */
const JOINED: Readonly<Record<string, (here: unknown, there: readonly { computer: string; answer: unknown }[], params: unknown) => Record<string, unknown>>> = {
  [M.routineList.name]: (here, there) => {
    // The same file on two environments: each has the routine, and one of them runs it.
    const by = new Map<string, Routine>();
    for (const r of [here, ...there.map((t) => t.answer)].flatMap((a) => (a as { routines: Routine[] }).routines)) { const had = by.get(r.id); if (had === undefined || (had.state === "duplicate" && r.state !== "duplicate")) by.set(r.id, r); }
    return { routines: [...by.values()] };
  },
  // (Each is of the environment its folder is on, so none is in two lists.)
  [A.codeRoutineList.name]: (here, there) => ({ routines: [here, ...there.map((t) => t.answer)].flatMap((a) => (a as { routines: CodeRoutine[] }).routines) }),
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
  #last: LastLists | undefined;
  #lists(): LastLists {
    if (this.#last !== undefined) return this.#last;
    let read: unknown;
    // (A file that can't be read is as none: the next answer writes it anew.)
    try { read = this.o.routines?.read(); } catch { read = undefined; }
    return this.#last = Object.fromEntries(Object.entries(KEPT).map(([method, k]) => [method, z.record(z.string(), k.shape).safeParse((read as LastLists | undefined)?.[method]).data ?? {}]));
  }

  /** What makes something there and got no answer, by what was asked, with the id it went under. */
  readonly #unheard = new Map<string, string>();
  /** The id a call that makes something goes under: a new one, but for the same words pressed again after that environment couldn't be reached. What they
   *  made is found there under it, if they had arrived (`startedId`). Once it is listed here the person has it, and the same words are a new one. */
  #once(what: string): string {
    const had = this.#unheard.get(what);
    this.#unheard.delete(what);
    return had === undefined || this.o.listed?.(startedId(had)) === true ? randomBytes(12).toString("hex") : had;
  }

  readonly #order = new InOrder();

  /** `here` runs the call's own handler on this environment; one that says something is given what to call once that stands (`MethodContext.stands`).
   *  Calls about one thing take effect as they came (`in-order.ts`). */
  async through(method: string, params: unknown, caller: Caller, here: (stands?: () => void) => Promise<unknown> | unknown, more: With = {}): Promise<unknown> {
    const at = standing(method, params);
    if (at === undefined) return this.#through(method, params, caller, here, more);
    return this.#order.run(at, (goes) => this.#through(method, params, caller, () => { const doing = at.says === true ? here(goes.stands) : here(); goes.begun(); return doing; }, more, goes));
  }

  async #through(method: string, params: unknown, caller: Caller, here: () => Promise<unknown> | unknown, more: With, goes?: Goes): Promise<unknown> {
    // What only a paired phone may do is asked before anything else, wherever the thing is.
    const { paired } = LIVES.get(method) ?? {};
    if (paired !== undefined && caller.kind === "user") { try { requirePairedPhone(caller, this.o.phoneMay, paired); } catch (err) { throw toMethodError(err); } }
    const lives = caller.kind === "user" ? carried(method) : undefined, there = this.o.there();
    // (`first`: that handler comes to the door itself, `KeptThere.act`.)
    if (caller.kind !== "user" || lives === undefined || lives.first !== undefined || there === undefined) return here();
    if (lives.all === true) return this.#all(there, method, params, caller, here);
    const id = lives.key === undefined ? undefined : (params as Record<string, unknown> | undefined)?.[lives.key];
    let keeper = lives.of === "library" ? this.o.library?.() : typeof id !== "string" ? undefined : lives.of === "environment" ? there.others().find((c) => c.toLowerCase() === (this.o.environment?.(id) ?? id).toLowerCase())
      : lives.of === "routine" ? await this.#routineAt(there, id) : lives.of === "project" ? await this.#projectAt(there, id) : lives.of === "bot" ? there.runsBot?.(id) : lives.bot === true ? there.botAt?.(id) : await this.#sessionAt(there, id);
    if (typeof id === "string" && this.o.where?.[method] !== undefined) keeper = this.o.where[method]!(id, keeper);
    if (keeper === undefined) return here();
    let shown: unknown;
    const what = lives.once === true ? JSON.stringify([keeper, method, params, caller.device ?? null, more]) : undefined, once = what === undefined ? undefined : this.#once(what);
    try {
      const asking = there.act(keeper, { ...asked(method, this.o.along?.[method] === undefined ? params : { ...(params as object), ...this.o.along[method]!(caller) }, caller, more), ...(once === undefined ? {} : { once }) }, lives.of);
      goes?.begun();
      const answer = await asking;
      shown = SHOWN[method]?.(answer, caller, this.o.phoneMay) ?? answer;
    } catch (err) {
      // Away or older: what is known here. A refusal is that environment's answer, and stands.
      const older = err instanceof OlderPlace;
      this.o.failed?.[method]?.({ computer: keeper, params: (params ?? {}) as Record<string, unknown> });
      if (what !== undefined && err instanceof ContractError && err.code === "computer_offline") {
        this.#unheard.set(what, once!);
        while (this.#unheard.size > UNHEARD_MAX) this.#unheard.delete(this.#unheard.keys().next().value!);
      }
      if ((lives.elseHere === true && (older || !(err instanceof ContractError && err.code === "refused"))) || (lives.older !== undefined && older)) return here();
      throw toMethodError(err);
    }
    try { return await this.o.done?.[method]?.({ computer: keeper, params: (params ?? {}) as Record<string, unknown>, answer: shown, caller, ...more }) ?? shown; } catch (err) { throw toMethodError(err); }
  }

  async #sessionAt(there: There, id: string): Promise<string | undefined> {
    // (One that is being handed over this moment: where it is afterwards.)
    await there.settled(id);
    return there.acts(id);
  }

  async #projectAt(there: There, id: string): Promise<string | undefined> {
    await there.settled(id);
    return this.o.projectAt?.(id);
  }

  /** A routine isn't told to the others: the environments are asked for theirs, once for one nobody has named yet. */
  async #routineAt(there: There, id: string): Promise<string | undefined> {
    if (this.o.routineHere?.(id) !== false) return undefined;
    const at = () => there.others().find((c) => this.#lists()[M.routineList.name]![c]?.some((r) => r.id === id && (r as Routine).state !== "duplicate"));
    if (at() === undefined) await this.#others(there, { method: M.routineList.name, params: {} });
    return at();
  }

  async #all(there: There, method: string, params: unknown, caller: User, here: () => Promise<unknown> | unknown): Promise<unknown> {
    const kept = KEPT[method];
    // (The whole list, whichever bot is asked about: it is what is kept.)
    const [own, others] = await Promise.all([here(), this.#others(there, asked(method, kept === undefined ? params : {}, caller))]);
    if (kept !== undefined) {
      const bot = (params as { bot?: string } | undefined)?.bot, lists = this.#lists()[method]!;
      others.answers = there.others().map((computer) => ({ computer, answer: { routines: (lists[computer] ?? []).filter((r) => bot === undefined || (r as Routine).bot === bot).map((r) => (others.away.includes(computer) ? kept.away(r) : r)) } }));
    }
    return { ...JOINED[method]!(own, others.answers, params), ...(others.away.length === 0 ? {} : { away: others.away }) };
  }

  #keep(there: There, method: string, computer: string, routines: { id: string }[]): void {
    const lists = this.#lists(), known = new Set(there.others());
    if (Bun.deepEquals(lists[method]![computer], routines)) return;
    this.#last = { ...lists, [method]: { ...Object.fromEntries(Object.entries(lists[method]!).filter(([c]) => known.has(c))), [computer]: routines } };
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
        if (KEPT[call.method] !== undefined) this.#keep(there, call.method, computer, (answer as { routines: { id: string }[] }).routines);
      } catch (err) {
        away.push(computer);
        if (there.linked(computer)) this.o.log?.(`[links] ${call.method} of ${computer}: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`);
      } finally { clearTimeout(late); }
    }));
    return { answers, away: away.sort() };
  }
}

const PHONES = ["ios", "android", "web"] as const;
/** The call as it goes there: a phone's says which phone, for that environment's own record of it. */
export const asked = (method: string, params: unknown, caller: User, { by, named, window, pages }: With = {}): KeptAct => {
  const client = PHONES.find((c) => c === caller.client);
  return {
    method, params: (params ?? {}) as Record<string, unknown>, ...(isPhoneCaller(caller) ? { phone: true as const } : {}),
    ...(isPhoneCaller(caller) && client !== undefined && caller.device !== undefined ? { by: { device: caller.device, client } } : {}),
    ...(by === undefined ? {} : { startedBy: by }), ...(named === undefined ? {} : { named }), ...(window === undefined ? {} : { window }), ...(pages === undefined ? {} : { pages }),
  };
};

/** A page in a bot's conversation is open where the bot runs (`where`, for the two calls a page's place makes). */
export const pagesWhere = (there: () => Pick<There, "botAt"> | undefined): Record<string, (id: string, keeper: string | undefined) => string | undefined> =>
  Object.fromEntries(["mcpApp.open", "mcpApp.request"].map((m) => [m, (id: string, keeper: string | undefined) => keeper ?? there()?.botAt?.(id)]));
