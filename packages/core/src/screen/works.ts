// Who uses which of the person's computers now, on all of them (protocol `screen.ts`, `ScreenWork`): this environment's own uses (bot-screen.ts) and what the others
// say of theirs, for the card in the chat, which shows on whichever device the person looks at.
//
// * **An environment tells the others** (`screen.work.told`, a notice), only where both name `LINK_FEATURE_SCREEN_WORK`: each change of its own uses, and the whole list
//   when a link comes up. Never a picture: that is asked for by whoever looks (`screen.work`), of the environment that has it. An older one tells nothing.
// * **Each notice has a number** of the environment that has the use, and only grows, over its restarts too: one that comes late changes nothing.
// * **A link that goes down** takes what was known from there away at once. The list at the next one is the whole truth, not an addition.
// * **A private chat's use** goes over no link and into no other device's list: whoever may know the chat hears of it (`knowsPrivate`, daemon.ts).
// * **The conversation's environment** says there when its turn is over (`screen.work.over`), so the use ends at once and not after the idle minute.
import { z } from "zod";
import { BotId, type Caller, LINK_FEATURE_SCREEN_WORK, SCREEN_METHODS as M, ScreenWork, SessionId } from "@waifucave/moss-protocol";
import type { Unsubscribe } from "../contracts/common";
import type { LinkTransport } from "../contracts/link-transport";
import { isCodeWindow, type MossConn } from "../ipc/moss";
import { viewerOf } from "../links/through-here";
import { handler, requireUser, type MethodContext, type MethodHandler } from "../rpc/handler";
import { keyOf, type Private, type Work, type Worker } from "./bot-screen";

export const WORK_TOLD = "screen.work.told";
export const WORK_OVER = "screen.work.over";
/** How many uses of one environment are taken from it. */
const LIST_MAX = 256;

/** A device as the person's list has it. */
export interface WorkDevice { id: string; name: string; kind: string; os?: string }

/** How "Your … has control" names a device: by its kind, or by its own name where the person has two of a kind. */
export function deviceWord(id: string, all: readonly WorkDevice[]): string | undefined {
  const d = all.find((x) => x.id === id);
  if (d === undefined) return undefined;
  const kind = (x: WorkDevice): string | undefined => x.os === "ios" ? (/ipad/i.test(x.name) ? "iPad" : "iPhone") : x.os === "android" ? "Android phone" : x.os === "macos" ? "Mac" : x.os === "windows" ? "PC" : undefined;
  const word = kind(d);
  return word === undefined || all.some((x) => x.id !== id && kind(x) === word) ? d.name : word;
}

const Told = z.object({
  bot: BotId.optional(), session: SessionId.optional(),
  on: ScreenWork.shape.on, app: ScreenWork.shape.app, doing: ScreenWork.shape.doing, picture: ScreenWork.shape.picture, pointer: ScreenWork.shape.pointer, tab: ScreenWork.shape.tab,
  /** The device that has it, and how it is called. */
  held: z.object({ device: z.string().min(1).max(256), by: z.string().min(1).max(200).optional() }).optional(),
});
type Told = z.infer<typeof Told>;
const one = (w: Worker): boolean => (w.bot === undefined) !== (w.session === undefined);
const Notice = z.union([
  z.object({ n: z.number().int().positive(), list: z.array(Told).max(LIST_MAX) }),
  z.object({ n: z.number().int().positive(), bot: BotId.optional(), session: SessionId.optional(), now: Told.nullable() }),
]);
const Over = z.object({ session: SessionId });

export interface ScreenWorksOptions {
  /** This environment. */
  self(): { device: string; computer: string } | undefined;
  /** Its own uses. */
  own(): readonly Work[];
  devices(): readonly WorkDevice[];
  /** The environment's name, for one of the person's other computers. */
  computerOf(device: string): string | undefined;
  /** Something changed; `now` for the device it is said to (`shown`). `priv`: only for those who may know the private chat it is of. */
  changed(who: Worker, computer: string, now: ((device: string | undefined) => ScreenWork) | null, priv: boolean): void;
  /** A conversation's turn is over on `device`, its own environment. */
  over(session: string, device: string): void;
  now?(): number;
  log?(line: string): void;
}

interface There { list: Map<string, Told & { at: number }>; seen: Map<string, number>; whole: number }

export class ScreenWorks {
  readonly #there = new Map<string, There>();
  /** When each use here began, by its key. */
  readonly #since = new Map<string, number>();
  /** The links the whole list went over. */
  readonly #greeted = new Set<string>();
  #link: { transport: Pick<LinkTransport, "connect" | "onNotify" | "watch" | "links">; mayCall(device: string): boolean; off: Unsubscribe[] } | undefined;
  #n = 0;

  constructor(private readonly o: ScreenWorksOptions) {}

  /** The links are up. */
  linksUp(transport: Pick<LinkTransport, "connect" | "onNotify" | "watch" | "links">, mayCall: (device: string) => boolean): void {
    this.close();
    const off: Unsubscribe[] = [];
    this.#link = { transport, mayCall, off };
    off.push(transport.onNotify(WORK_TOLD, (raw, from) => { if (mayCall(from)) this.#heard(raw, from); }));
    off.push(transport.onNotify(WORK_OVER, (raw, from) => { const p = Over.safeParse(raw); if (p.success && mayCall(from)) this.o.over(p.data.session, from); }));
    off.push(transport.watch((v) => { if (v.up) this.#greet(v.peer); else this.#down(v.peer); }));
    for (const v of transport.links()) if (v.up) this.#greet(v.peer);
  }

  close(): void {
    for (const off of this.#link?.off.splice(0) ?? []) off();
    this.#link = undefined;
    for (const device of [...this.#there.keys()]) this.#down(device);
    this.#greeted.clear();
  }

  // ---- this environment's

  /** A use here as a device sees it. */
  shown(now: Work, device: string | undefined): ScreenWork {
    const self = this.o.self(), { held, private: _p, ...rest } = now;
    return this.#shown({ ...rest, ...(held === undefined ? {} : { held: this.#holder(held) }) }, self?.computer ?? "", true, device);
  }

  worked(who: Worker, now: Work | null, priv?: Private): void {
    // (A private chat that another environment keeps: whoever may know it is not here.)
    if (priv === "elsewhere") return;
    const key = keyOf(who), self = this.o.self();
    if (now === null) this.#since.delete(key); else if (!this.#since.has(key)) this.#since.set(key, this.#time());
    if (self === undefined) return;
    this.o.changed(who, self.computer, now === null ? null : (device) => this.shown(now, device), priv !== undefined);
    if (priv !== undefined) return;
    const said = { n: this.#next(), ...who, now: now === null ? null : this.#told(now) };
    for (const device of this.#listeners()) this.#send(device, WORK_TOLD, said);
  }

  /** The turn of a conversation here is over: what it used elsewhere is told so. */
  turnOver(session: string, bot?: string): void {
    for (const [device, t] of this.#there) if (t.list.has(keyOf({ session })) || (bot !== undefined && t.list.has(bot))) this.#send(device, WORK_OVER, { session });
  }

  // ---- all

  /** `knows`: whether who asks may know of a private chat's use. */
  list(device: string | undefined, knows: (now: Work) => boolean = () => false): ScreenWork[] {
    const rows = this.o.own().filter((w) => w.private === undefined || knows(w)).map((w) => ({ at: this.#since.get(keyOf(w)) ?? 0, work: this.shown(w, device) }));
    for (const [from, t] of this.#there) {
      const computer = this.o.computerOf(from);
      if (computer !== undefined) for (const w of t.list.values()) rows.push({ at: w.at, work: this.#shown(w, computer, false, device) });
    }
    return rows.sort((a, b) => b.at - a.at).slice(0, LIST_MAX).map((r) => r.work);
  }

  #shown(w: Told, computer: string, here: boolean, device: string | undefined): ScreenWork {
    const { held, at: _at, ...rest } = w as Told & { at?: number };
    // (A phone is one device whichever environment it is linked to.)
    const mine = held !== undefined && held.device.split("@")[0] === (device ?? this.o.self()?.device)?.split("@")[0];
    return { ...rest, computer, ...(here ? { here: true as const } : {}), ...(held === undefined ? {} : { taken: { ...(mine ? { mine: true as const } : {}), ...(held.by === undefined ? {} : { by: held.by }) } }) };
  }

  #holder(device: string): NonNullable<Told["held"]> {
    const by = deviceWord(device.split("@")[0]!, this.o.devices());
    return { device, ...(by === undefined ? {} : { by }) };
  }
  #told(now: Work): Told { const { held, private: _p, ...rest } = now; return { ...rest, ...(held === undefined ? {} : { held: this.#holder(held) }) }; }

  // ---- the others

  #time(): number { return (this.o.now ?? Date.now)(); }
  #next(): number { return this.#n = Math.max(this.#n + 1, this.#time()); }

  #knows(device: string): boolean {
    const l = this.#link;
    return l !== undefined && l.mayCall(device) && l.transport.links().some((v) => v.peer === device && v.up && v.features?.includes(LINK_FEATURE_SCREEN_WORK) === true);
  }
  #listeners(): string[] { return this.#link === undefined ? [] : this.#link.transport.links().filter((v) => v.up && this.#knows(v.peer)).map((v) => v.peer); }

  /** The whole list, once for each time a link comes up. */
  #greet(device: string): void {
    if (this.#greeted.has(device) || !this.#knows(device)) return;
    this.#greeted.add(device);
    this.#send(device, WORK_TOLD, { n: this.#next(), list: this.o.own().filter((w) => w.private === undefined).map((w) => this.#told(w)) });
  }

  #down(device: string): void {
    this.#greeted.delete(device);
    const t = this.#there.get(device);
    if (t === undefined) return;
    this.#there.delete(device);
    const computer = this.o.computerOf(device);
    if (computer !== undefined) for (const w of t.list.values()) this.o.changed(whoOf(w), computer, null, false);
  }

  #heard(raw: unknown, device: string): void {
    const p = Notice.safeParse(raw), computer = this.o.computerOf(device);
    if (!p.success || computer === undefined) return;
    let t = this.#there.get(device);
    if (t === undefined) this.#there.set(device, t = { list: new Map(), seen: new Map(), whole: 0 });
    if ("list" in p.data) {
      const { n, list } = p.data;
      if (n <= t.whole) return;
      t.whole = n;
      const now = new Map(list.filter(one).map((w) => [keyOf(w), w] as const));
      // (What is said of one use later than this list stands.)
      const later = (key: string): boolean => (t.seen.get(key) ?? 0) > n;
      for (const [key, w] of [...t.list]) if (!now.has(key) && !later(key)) this.#set(t, computer, whoOf(w), null);
      for (const [key, w] of now) if (!later(key)) this.#set(t, computer, whoOf(w), w);
      for (const [key, at] of [...t.seen]) if (at <= n) t.seen.delete(key);
      return;
    }
    const { n, now, ...who } = p.data, key = one(who) ? keyOf(who) : undefined;
    if (key === undefined || n <= t.whole || n <= (t.seen.get(key) ?? 0) || (now !== null && (!one(now) || keyOf(now) !== key))) return;
    t.seen.set(key, n);
    this.#set(t, computer, whoOf(who), now);
  }

  #set(t: There, computer: string, who: Worker, now: Told | null): void {
    const key = keyOf(who), had = t.list.get(key);
    if (now === null) { if (!t.list.delete(key)) return; } else {
      if (had === undefined && t.list.size >= LIST_MAX) return;
      t.list.set(key, { ...now, at: had?.at ?? this.#time() });
    }
    this.o.changed(who, computer, now === null ? null : (to) => this.#shown(now, computer, false, to), false);
  }

  #send(device: string, method: string, params: unknown): void {
    this.#link?.transport.connect(device).then((l) => l.notify(method, params, { priority: "control" })).catch((err: unknown) => this.o.log?.(`${method} didn't reach an environment: ${err instanceof Error ? err.message : String(err)}`));
  }
}

const whoOf = (w: Worker): Worker => (w.bot !== undefined ? { bot: w.bot } : { session: w.session! });

/** Who is told what a bot or a session does at a computer: the person's own windows and devices, and MOSS's own parts in them (never another plugin, whatever it was allowed). */
export const hearsWork = (caller: Caller): boolean => caller.kind !== "plugin" || caller.pluginId === "moss" || caller.pluginId.startsWith("moss/");

type Conn = Pick<MossConn, "role" | "program" | "surface" | "peerPid">;
/** A window of MOSS Code, or a part in one: a part has a connection of its own, of the same process. */
export const ofCodeWindow = (conn: Conn, all: readonly Conn[]): boolean =>
  isCodeWindow(conn) || (conn.role === "layer" && conn.peerPid !== undefined && all.some((c) => c.peerPid === conn.peerPid && isCodeWindow(c)));

/** `screen.works`: the person's own, on this device's link or in their window. */
export function screenWorksHandlers(works: Pick<ScreenWorks, "list">, knows?: (now: Work, ctx: MethodContext) => boolean): Record<string, MethodHandler> {
  return {
    [M.screenWorks.name]: handler(M.screenWorks, (_p, ctx) => {
      requireUser(ctx, "read who uses a computer");
      return { list: works.list(viewerOf(ctx), (now) => knows?.(now, ctx) === true) };
    }),
  };
}
