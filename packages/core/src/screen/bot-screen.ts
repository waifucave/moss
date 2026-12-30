// What a bot or a coding session does on this environment's screen, for the person's devices, and the screen taken over from it (`screen.work`, `screen.take`,
// `screen.giveBack`; protocol `screen.ts`). `screen.bot` and `screen_bot_changed` say the same of a bot alone, for clients from before a session had this.
// What the other environments say of theirs, and how they are told of this one's: works.ts.
//
// * **One row for each who works**: a bot, in whichever of its conversations; a coding session, by its own id, also one that a bot started.
// * **What the person holds stays shown** until it is given back, whatever the bot goes on with meanwhile: a screen they have while it opens a page, a page they
//   have while it uses an app. The bot's new use stands behind it, and is shown from the give-back on.
// * **A private chat's use** is known where the chat is (`knows`): neither the person's other devices nor their other environments are told of it.
// * **A browser of its own** (MOSS's built-in one) is a use as well, with the same pictures. It is taken over by its tab (`browser.take`), which is only told of here.
// * **The pictures are the bot's own** (the owner, 2026-12-15: no stream in a small view that nobody may be looking at): the ones OpenSky's calls hand back to it,
//   the newest alone, made small for a phone's link and kept in memory. Nothing is captured for this. They go when the bot's use of the screen ends, and none is
//   kept while the screen is being unlocked.
// * **Take over** is of the device that watches the screen (`screen.watch`), through that watch. Until it is given back the bot's acts on apps and the screen here are
//   refused, the call that runs is ended, and the bot is told; its files, its commands and every other bot go on.
// * **It ends** with `screen.giveBack`, or `AGAIN_MS` after the watch ended however it did (stopped, the link down, the device revoked), unless the same device
//   takes it again by then, as it does for another display. The bot is told and goes on.
import { ERR, MOSS_ERR, SCREEN_BOT_PICTURE_MAX, SCREEN_BOT_PICTURE_SIDE, SCREEN_METHODS as M, type Caller, type ScreenBot, type ScreenWork } from "@waifucave/moss-protocol";
import { z } from "zod";
import type { DeliveredInput } from "../contracts/session-host";
import { onlyHere, viewerOf } from "../links/through-here";
import { handler, MethodError, type MethodContext, type MethodHandler } from "../rpc/handler";

export const AGAIN_MS = 3_000;
/** At most one picture is told of in this time. */
export const PICTURE_MS = 1_000;
/** How long the bot still counts as at work there after its last call, while its turn goes on. */
export const IDLE_MS = 60_000;
export const SCREEN_LABEL = "Screen";

export const screenTakenText = (computer: string): string =>
  `The person took over the screen of ${computer}. You can't use its apps or its screen until they give it back: a message tells you when they do. Go on with something else, or end your turn.`;
export const screenGivenBackText = (computer: string): string => `The person gave the screen of ${computer} back. Things may look different now: look again before you act, then go on where you were.`;
/** What the call that ran reads. */
export const screenEndedText = (computer: string): string =>
  `The person took over the screen of ${computer} while this call was under way, so it was ended where it stood. Part of it may be done. Don't try again: a message tells you when they give the screen back.`;
/** What an act is refused with meanwhile. */
export const screenHeldLine = (computer: string): string =>
  `The person has the screen of ${computer} now. Nothing was done. Don't try again: a message tells you when they give it back. Go on with something else, or end your turn.`;

export interface Picture { width: number; height: number; data: string }

/** Who works: exactly one of the two. */
export interface Worker { bot?: string; session?: string }
/** A private chat's use (`SessionView.private`): of a chat here, or of one another environment keeps, which nobody here is told of. */
export type Private = "here" | "elsewhere";
/** `view`: the session as this environment has it; `there`: what the environment that keeps it says of one that is not here. */
export const privacyOf = (view: { private?: true | undefined } | undefined, there: { private?: true | undefined } | undefined): Private | undefined =>
  view !== undefined ? (view.private === true ? "here" : undefined) : there?.private === true ? "elsewhere" : undefined;
/** One use as this environment keeps it. `held`: the device that has it (`viewerOf`). */
export type Work = Omit<ScreenWork, "computer" | "here" | "taken"> & { held?: string; private?: Private };
/** The key of one: a bot's id, or a session's after a blank, which no bot's id has. */
export const keyOf = (w: Worker): string => w.bot ?? ` ${w.session}`;
const workerOf = (key: string): Worker => (key.startsWith(" ") ? { session: key.slice(1) } : { bot: key });

export interface BotScreensOptions {
  computer(): string;
  /** The device that watches a screen here through this stream (`ScreenHost.viewer`). */
  viewer(stream: string): string | undefined;
  /** The bots' own feed (`screen_bot_changed`). */
  changed(bot: string, now: ScreenBot | null): void;
  /** Every use's (works.ts). `priv`: a private chat's, said with its end too. */
  worked?(who: Worker, now: Work | null, priv?: Private): void;
  /** Tells the bot or the session, where its conversation is. */
  tell(who: Worker, input: DeliveredInput): Promise<unknown>;
  /** Ends what the bot's sessions run on the screen now. */
  stop(sessions: readonly string[]): void;
  /** A picture made small enough to send; undefined when it can't be read. */
  shrink(bytes: Uint8Array): Promise<Picture | undefined>;
  now?(): number;
  log?(line: string): void;
  againMs?: number;
  pictureMs?: number;
  idleMs?: number;
}

interface Row {
  on: ScreenWork["on"];
  /** The bot that started this coding session. */
  startedBy?: string;
  /** The page, in a browser of its own, and the device that has it. */
  tab?: string;
  tabHeld?: string;
  app?: string;
  doing?: string;
  pointer?: { x: number; y: number };
  picture?: Picture & { number: number };
  /** What the picture is of, where OpenSky said it: an app, or a display. */
  of?: string;
  sessions: Set<string>;
}
interface Holder { device: string; stream: string; timer?: ReturnType<typeof setTimeout> }

export class BotScreens {
  /** What each does, the newest last; before it only what the person holds of it. */
  readonly #rows = new Map<string, Row[]>();
  readonly #private = new Map<string, Private>();
  readonly #holders = new Map<string, Holder>();
  /** What a session's running call is called, until it reaches the screen. */
  readonly #doing = new Map<string, string>();
  readonly #from = new Map<string, string>();
  /** The bots whose own feed says something now. */
  readonly #said = new Set<string>();
  /** The picture that waits its turn, by who works. */
  readonly #next = new Map<string, { row: Row; bytes: Uint8Array; pointer?: { x: number; y: number }; of?: string }>();
  readonly #busy = new Set<string>();
  readonly #told = new Map<string, number>();
  readonly #idle = new Map<string, ReturnType<typeof setTimeout>>();
  /** The sessions whose looks OpenSky tells of as they happen: the pictures of their calls' answers are the same ones again. */
  readonly #tells = new Set<string>();
  #number = 0;
  #blind = false;
  #closed = false;

  constructor(private readonly o: BotScreensOptions) {}

  // ---- what the bot does

  /** A call of the session begins; `title` is what the bot calls it, `from` the other environment its conversation is on. */
  began(session: string, title: unknown, from?: string): void {
    if (from === undefined) this.#from.delete(session); else this.#from.set(session, from);
    const said = sayable(title);
    if (said !== undefined) this.#doing.set(session, said);
    else this.#doing.delete(session);
  }

  /** An act was let through: on an app, on the whole screen, or on a page of the built-in browser. `coding`: of a coding session, which a bot may have started;
   *  `bot` undefined says the same. `private`: a private chat's. */
  acted(bot: string | undefined, session: string, at: { on: ScreenWork["on"]; app?: string; tab?: string }, whose: { coding?: boolean; private?: Private | undefined } = {}): void {
    clearTimeout(this.#idle.get(session));
    this.#idle.delete(session);
    const own = bot === undefined || whose.coding === true, key = own ? keyOf({ session }) : bot, rows = this.#rows.get(key) ?? [], last = rows.at(-1);
    const app = at.app?.slice(0, 80).toWellFormed() || undefined, doing = this.#doing.get(session);
    if (last !== undefined && last.on === at.on && last.app === app && last.tab === at.tab && last.doing === doing && last.sessions.has(session)) return;
    if (whose.private !== undefined) this.#private.set(key, whose.private);
    // (A browser's looks aren't told one by one, whatever an app's in the same turn were.)
    if (at.on === "browser" && last?.on !== "browser") this.#tells.delete(session);
    // The same one goes on, or the last one becomes it with its last picture, still the newest it saw; what the person holds stays as it is, and the new one stands behind it.
    const row: Row = rows.find((r) => (at.on === "browser" ? r.tab !== undefined && r.tab === at.tab : r.on !== "browser")) ?? (last !== undefined && !this.#has(key, last) ? last : { on: at.on, sessions: new Set() });
    if (row.tab !== at.tab) delete row.tabHeld;
    row.on = at.on;
    if (app === undefined) delete row.app; else row.app = app;
    if (doing === undefined) delete row.doing; else row.doing = doing;
    if (at.tab === undefined) delete row.tab; else row.tab = at.tab;
    if (own && bot !== undefined) row.startedBy = bot;
    row.sessions.add(session);
    this.#rows.set(key, [...rows.filter((r) => r !== row), row]);
    this.#tidy(key);
    this.#tell(key);
  }

  /** Whether the person has this one. */
  #has(key: string, row: Row): boolean { return row.on === "browser" ? row.tabHeld !== undefined : this.#holderOf(key) !== undefined; }
  /** What is shown of it: what the person holds, else what it does now. */
  #shown(key: string): Row | undefined { const rows = this.#rows.get(key); return rows?.find((r) => this.#has(key, r)) ?? rows?.at(-1); }
  /** Its last use stays while a session of its works there, and every one the person holds. */
  #tidy(key: string): void {
    const rows = (this.#rows.get(key) ?? []).filter((r) => r.sessions.size > 0 || this.#has(key, r)), left = rows.filter((r, i) => i === rows.length - 1 || this.#has(key, r));
    if (left.length > 0) this.#rows.set(key, left); else this.#rows.delete(key);
  }

  /** A page of the built-in browser is the person's now, on `device`, or nobody's. */
  tabHeld(tab: string, device: string | undefined): void {
    for (const [key, rows] of [...this.#rows]) {
      const row = rows.find((r) => r.tab === tab);
      if (row === undefined || row.tabHeld === device) continue;
      if (device === undefined) delete row.tabHeld; else row.tabHeld = device;
      this.#tidy(key);
      this.#tell(key);
    }
  }

  /** The page is closed: what was done there is over. */
  tabClosed(tab: string): void {
    for (const [key, rows] of [...this.#rows]) {
      const left = rows.filter((r) => r.tab !== tab);
      if (left.length === rows.length) continue;
      this.#rows.set(key, left);
      this.#tidy(key);
      if (!this.#rows.has(key)) this.#told.delete(key);
      this.#tell(key);
    }
  }

  /** The bot took a picture there. `pointer`: where its own pointer was in it, where that is known. */
  #pictured(key: string, row: Row, bytes: Uint8Array, pointer?: { x: number; y: number }, of?: string): void {
    if (this.#blind || this.#closed) return;
    this.#next.set(key, { row, bytes, ...(pointer === undefined ? {} : { pointer }), ...(of === undefined ? {} : { of }) });
    void this.#take(key);
  }

  /** What a call gave back to the bot: the newest picture in it, unless its looks were told of one by one. */
  answered(session: string, content: readonly unknown[]): void {
    const at = this.#at(session), bytes = at === undefined || this.#tells.has(session) ? undefined : lastPicture(content);
    if (at !== undefined && bytes !== undefined) this.#pictured(at.key, at.row, bytes);
  }

  /** OpenSky's word on one look or act (`LookNotice`). */
  looked(session: string, look: { app?: string; display?: number; pointer?: { x: number; y: number }; image?: string }): void {
    const at = this.#at(session);
    if (at === undefined || this.#blind) return;
    const { key, row } = at;
    this.#tells.add(session);
    const of = look.app ?? (look.display === undefined ? undefined : `display ${look.display}`);
    if (look.image !== undefined) return this.#pictured(key, row, Buffer.from(look.image, "base64"), look.pointer, of);
    const next = this.#next.get(key), waits = next?.row === row ? next : undefined;
    // Its pointer in another app has no place in this one's picture.
    if (of !== (waits ?? row).of) return;
    if (waits !== undefined) this.#next.set(key, { row, bytes: waits.bytes, ...(of === undefined ? {} : { of }), ...(look.pointer === undefined ? {} : { pointer: look.pointer }) });
    else if (!Bun.deepEquals(row.pointer, look.pointer)) {
      if (look.pointer === undefined) delete row.pointer; else row.pointer = look.pointer;
      this.#tell(key);
    }
  }

  /** Its last call that ran is over; its turn may go on. */
  callOver(session: string): void {
    this.#doing.delete(session);
    if (this.#at(session) === undefined) return;
    clearTimeout(this.#idle.get(session));
    const timer = setTimeout(() => this.ended(session), this.o.idleMs ?? IDLE_MS);
    (timer as { unref?: () => void }).unref?.();
    this.#idle.set(session, timer);
  }

  /** What this session does now. */
  #at(session: string): { key: string; row: Row } | undefined {
    for (const [key, rows] of this.#rows) { const row = rows.findLast((r) => r.sessions.has(session)); if (row !== undefined) return { key, row }; }
    return undefined;
  }

  /** The use of the screen in this session is over. */
  ended(session: string): void {
    this.#doing.delete(session);
    this.#from.delete(session);
    this.#tells.delete(session);
    clearTimeout(this.#idle.get(session));
    this.#idle.delete(session);
    for (const [key, rows] of [...this.#rows]) {
      const its = rows.filter((r) => r.sessions.delete(session) && r.sessions.size === 0);
      if (its.length === 0) continue;
      if (its.some((r) => this.#next.get(key)?.row === r)) this.#next.delete(key);
      // While the person has the screen the page keeps what it was taken from.
      this.#tidy(key);
      if (!this.#rows.has(key)) this.#told.delete(key);
      if (this.#rows.get(key)?.length !== rows.length) this.#tell(key);
    }
  }

  /** No picture is taken in while this is true (the screen is being unlocked). */
  blind(on: boolean): void {
    this.#blind = on;
    if (on) this.#next.clear();
  }

  /** The device that has the screen from it: taken from itself, or from the bot that started it. */
  #holderOf(key: string): Holder | undefined {
    const by = this.#rows.get(key)?.find((r) => r.startedBy !== undefined)?.startedBy;
    return this.#holders.get(key) ?? (by === undefined ? undefined : this.#holders.get(by));
  }

  /** What the bots' own feed says of one: its own use of an app or the screen, else that of a coding session it started. */
  #rowOfBot(bot: string): Row | undefined {
    return this.#rows.get(bot)?.findLast((r) => r.on !== "browser") ?? [...this.#rows.values()].flat().findLast((r) => r.startedBy === bot && r.on !== "browser");
  }

  #work(key: string): Work | null {
    const row = this.#shown(key), priv = this.#private.get(key);
    if (row === undefined) return null;
    const held = row.on === "browser" ? row.tabHeld : this.#holderOf(key)?.device;
    return {
      ...workerOf(key), on: row.on, ...(row.app === undefined ? {} : { app: row.app }), ...(row.doing === undefined ? {} : { doing: row.doing }),
      ...(row.picture === undefined ? {} : { picture: row.picture.number }), ...(row.pointer === undefined ? {} : { pointer: row.pointer }), ...(row.tab === undefined ? {} : { tab: row.tab }),
      ...(held === undefined ? {} : { held }), ...(priv === undefined ? {} : { private: priv }),
    };
  }
  work(who: Worker): Work | null { return this.#work(keyOf(who)); }
  works(): Work[] { return [...this.#rows.keys()].map((k) => this.#work(k)!); }
  /** The turn of a session of `device`, another environment, is over there. */
  endedThere(session: string, device: string): void { if (this.#from.get(session) === device) this.ended(session); }
  picture(who: Worker, after = 0): (Picture & { number: number }) | undefined {
    const p = this.#shown(keyOf(who))?.picture;
    return p === undefined || p.number === after ? undefined : p;
  }

  view(bot: string): ScreenBot | null {
    const row = this.#rowOfBot(bot);
    if (row === undefined || row.on === "browser") return null;
    return {
      bot, on: row.on, ...(row.app === undefined ? {} : { app: row.app }), ...(row.doing === undefined ? {} : { doing: row.doing }),
      ...(row.picture === undefined ? {} : { picture: row.picture.number }), ...(row.pointer === undefined ? {} : { pointer: row.pointer }),
      ...(this.#holders.has(bot) ? { taken: true as const } : {}),
    };
  }

  image(bot: string, after = 0): (Picture & { number: number }) | undefined {
    const p = this.#rowOfBot(bot)?.picture;
    return p === undefined || p.number === after ? undefined : p;
  }

  // ---- taken over

  /** The person has the screen from this bot, or from this session. */
  held(bot: string | undefined, session?: string): boolean { return (bot !== undefined && this.#holders.has(bot)) || (session !== undefined && this.#holders.has(keyOf({ session }))); }

  take(device: string, who: Worker, stream: string): void {
    const key = keyOf(who);
    if (this.o.viewer(stream) !== device) throw new MethodError(ERR.INVALID_REQUEST, "a screen is taken through the stream this device is watching it on", { code: "not_yours" });
    const had = this.#holders.get(key);
    if (had !== undefined && had.device !== device) throw new MethodError(ERR.INVALID_REQUEST, "another of the person's devices has this screen", { code: "held" });
    clearTimeout(had?.timer);
    this.#holders.set(key, { device, stream });
    if (had !== undefined) return;
    const its = this.#its(key);
    // Said before its call is ended, so the first thing it reads is why.
    this.#say(key, { from: "note", label: SCREEN_LABEL, text: screenTakenText(this.o.computer()), by: { kind: "core" } });
    if (its.length > 0) this.o.stop([...new Set(its.flatMap((k) => this.#rows.get(k)!.flatMap((r) => [...r.sessions])))]);
    for (const k of new Set([key, ...its])) this.#tell(k);
  }

  /** Whose screen is held with that of `key`: its own, and that of each coding session it started. */
  #its(key: string): string[] { return [...this.#rows].filter(([k, rows]) => k === key || rows.some((r) => r.startedBy === key)).map(([k]) => k); }

  giveBack(device: string, who: Worker): void {
    const key = keyOf(who), h = this.#holders.get(key);
    if (h === undefined) return;
    if (h.device !== device) throw new MethodError(ERR.INVALID_REQUEST, "this screen was taken by another device", { code: "not_yours" });
    this.#release(key, "it was given back");
  }

  /** A watch of the screen ended, however it did. */
  watchEnded(stream: string): void {
    for (const [key, h] of this.#holders) {
      if (h.stream !== stream || h.timer !== undefined) continue;
      h.timer = setTimeout(() => { if (this.#holders.get(key) === h) this.#release(key, "its watch ended"); }, this.o.againMs ?? AGAIN_MS);
      (h.timer as { unref?: () => void }).unref?.();
    }
  }

  close(): void {
    this.#closed = true;
    for (const h of this.#holders.values()) clearTimeout(h.timer);
    for (const t of this.#idle.values()) clearTimeout(t);
    this.#holders.clear();
    this.#rows.clear();
    this.#next.clear();
  }

  #release(key: string, why: string): void {
    clearTimeout(this.#holders.get(key)?.timer);
    this.#holders.delete(key);
    const its = this.#its(key);
    for (const k of its) this.#tidy(k);
    this.o.log?.(`the screen went back to ${workerOf(key).bot === undefined ? "a coding session" : "a bot"} (${why})`);
    this.#say(key, { from: "notice", label: SCREEN_LABEL, text: screenGivenBackText(this.o.computer()) });
    for (const k of new Set([key, ...its])) this.#tell(k);
  }

  /** One after the other, so that a take is never overtaken by its give-back. */
  #line: Promise<void> = Promise.resolve();
  #say(key: string, input: DeliveredInput): void {
    this.#line = this.#line.then(async () => {
      try { await this.o.tell(workerOf(key), input); } catch (err) { this.o.log?.(`who works wasn't told about the screen: ${err instanceof Error ? err.message : String(err)}`); }
    });
  }

  #tell(key: string): void {
    if (this.#closed) return;
    const work = this.#work(key), priv = this.#private.get(key);
    if (work === null) this.#private.delete(key);
    this.o.worked?.(workerOf(key), work, priv);
    const bot = workerOf(key).bot ?? this.#rows.get(key)?.find((r) => r.startedBy !== undefined)?.startedBy;
    for (const b of bot === undefined ? [...this.#said].filter((b) => this.view(b) === null) : [bot]) {
      const now = this.view(b);
      // (A page of its own is none of that feed's, and "nothing" is said once.)
      if (now === null && !this.#said.has(b)) continue;
      if (now === null) this.#said.delete(b); else this.#said.add(b);
      this.o.changed(b, now);
    }
  }

  /** The newest picture that waits, at most one in `PICTURE_MS`. */
  async #take(key: string): Promise<void> {
    if (this.#busy.has(key)) return;
    this.#busy.add(key);
    const now = this.o.now ?? Date.now, gap = this.o.pictureMs ?? PICTURE_MS;
    try {
      for (;;) {
        const wait = (this.#told.get(key) ?? Number.NEGATIVE_INFINITY) + gap - now();
        if (wait > 0) await Bun.sleep(wait);
        const next = this.#next.get(key);
        if (next === undefined) return;
        this.#next.delete(key);
        const small = await this.o.shrink(next.bytes).catch(() => undefined);
        const { row } = next;
        if (small === undefined || this.#rows.get(key)?.includes(row) !== true || this.#blind || this.#closed) continue;
        row.picture = { ...small, number: ++this.#number };
        if (next.pointer === undefined) delete row.pointer; else row.pointer = next.pointer;
        if (next.of === undefined) delete row.of; else row.of = next.of;
        this.#told.set(key, now());
        this.#tell(key);
      }
    } finally { this.#busy.delete(key); }
  }
}

/**
 * What a call is called, as a line for the person ("Writing in Notes"); undefined where it is no such line (code, a file's name, a bare name, "Run the script").
 * The device then says "Using Notes" or "Using this computer" in its own language, from what `ScreenBot` tells.
 */
export function sayable(title: unknown): string | undefined {
  if (typeof title !== "string") return undefined;
  const line = title.replace(/\s+/g, " ").trim().replace(/(?:\.+|…|。)$/, "").trim();
  if (line === "" || /[{}`;=|\\]|\w\(|\w_\w|:\/\/|\w\/\w+\/\w/.test(line)) return undefined;
  // One word of Latin letters is a name or a command; a language written without spaces says it all in one.
  if (/^[\x21-\x7e]+$/.test(line)) return undefined;
  if (/^(?:\w+ )?(?:(?:a|the|this|my|some) )?(?:js|javascript|scripts?|code|snippet|command|call|step|\S+\.(?:[cm]?[jt]sx?|py|sh|rb))(?: \d+)?$/i.test(line)) return undefined;
  return line.slice(0, 80).toWellFormed();
}

/** This engine asks OpenSky for that word. */
export const LOOK_TAKES = { look: true } as const;
/** OpenSky's word after a look or an act, to a host that asks for it (its access.mjs, `look`). The pointer is a part of the picture's width and height. */
export const LookNotice = z.object({
  version: z.literal(1), kind: z.literal("look"), session: z.string().min(1).max(256),
  app: z.string().max(512).optional().catch(undefined), title: z.string().max(512).optional().catch(undefined), display: z.number().int().min(0).optional().catch(undefined),
  pointer: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional().catch(undefined),
  image: z.string().max(24 * 1024 * 1024).optional().catch(undefined),
});

/** The newest picture of a call's answer. */
export function lastPicture(content: readonly unknown[]): Uint8Array | undefined {
  for (const c of [...content].reverse()) {
    const p = c as { type?: unknown; data?: unknown } | null;
    if (p?.type === "image" && typeof p.data === "string" && p.data !== "") return Buffer.from(p.data, "base64");
  }
  return undefined;
}

/** At most `SCREEN_BOT_PICTURE_MAX` bytes of JPEG. */
export async function shrinkForLink(bytes: Uint8Array): Promise<Picture | undefined> {
  const img = new Bun.Image(bytes, { maxPixels: 100_000_000 }).resize(SCREEN_BOT_PICTURE_SIDE, SCREEN_BOT_PICTURE_SIDE, { fit: "inside", withoutEnlargement: true });
  const small = await img.png().bytes();
  const { width, height } = await new Bun.Image(small).metadata();
  for (const quality of [75, 50, 30]) {
    const out = await new Bun.Image(small).jpeg({ quality }).bytes();
    if (out.length <= SCREEN_BOT_PICTURE_MAX) return { width, height, data: Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString("base64") };
  }
  return undefined;
}

/** The calls about who works here. The device is the one the authenticated link says, never a param. */
export function botScreenHandlers(o: { screens: BotScreens; self?: () => string; /** How a use here is shown to a device (works.ts). */ shown?: (now: Work, device: string | undefined) => ScreenWork; /** Whether who asks may know of a private chat's use. */ knows?: (now: Work, ctx: MethodContext) => boolean; deviceOf?: (ctx: MethodContext) => string | undefined }): Record<string, MethodHandler> {
  const asked = (p: { computer?: string }): void => { try { onlyHere(p.computer, o.self?.()); } catch (e) { throw new MethodError(ERR.INVALID_REQUEST, (e as Error).message, { code: "refused" }); } };
  const person = (ctx: MethodContext): void => {
    const c = ctx.caller as Caller;
    if (c.kind !== "user" && !(c.kind === "peer" && c.asKind === "user" && c.sessionId === undefined)) throw new MethodError(MOSS_ERR.NOT_THE_USER, "what is done on a screen is shown to the person alone");
  };
  const device = (ctx: MethodContext): string => {
    person(ctx);
    const d = o.deviceOf?.(ctx) ?? viewerOf(ctx);
    if (d === undefined) throw new MethodError(MOSS_ERR.ROLE_REFUSED, "a screen is taken from a device: this call didn't come on a device's link");
    return d;
  };
  return {
    [M.screenBot.name]: handler(M.screenBot, (p, ctx) => {
      person(ctx);
      asked(p);
      const image = o.screens.image(p.bot, p.after);
      return { now: o.screens.view(p.bot), ...(image === undefined ? {} : { image }) };
    }),
    [M.screenWork.name]: handler(M.screenWork, (p, ctx) => {
      person(ctx);
      asked(p);
      const all = o.screens.work(p), now = all === null || (all.private !== undefined && o.knows?.(all, ctx) !== true) ? null : all, image = now === null ? undefined : o.screens.picture(p, p.after);
      return { now: now === null || o.shown === undefined ? null : o.shown(now, o.deviceOf?.(ctx) ?? viewerOf(ctx)), ...(image === undefined ? {} : { image }) };
    }),
    [M.screenTake.name]: handler(M.screenTake, (p, ctx) => {
      const from = device(ctx);
      asked(p);
      o.screens.take(from, p, p.stream);
      return { ok: true as const };
    }),
    [M.screenGiveBack.name]: handler(M.screenGiveBack, (p, ctx) => {
      const from = device(ctx);
      asked(p);
      o.screens.giveBack(from, p);
      return { ok: true as const };
    }),
  };
}
