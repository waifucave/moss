// What a bot does on this environment's screen, for the person's other devices, and the screen taken over from it (`screen.bot`, `screen.take`,
// `screen.giveBack`, `screen_bot_changed`; protocol `screen.ts`).
//
// * **The pictures are the bot's own** (the owner, 2026-12-15: no stream in a small view that nobody may be looking at): the ones OpenSky's calls hand back to it,
//   the newest alone, made small for a phone's link and kept in memory. Nothing is captured for this. They go when the bot's use of the screen ends, and none is
//   kept while the screen is being unlocked.
// * **Take over** is of the device that watches the screen (`screen.watch`), through that watch. Until it is given back the bot's acts on apps and the screen here are
//   refused, the call that runs is ended, and the bot is told; its files, its commands and every other bot go on.
// * **It ends** with `screen.giveBack`, or `AGAIN_MS` after the watch ended however it did (stopped, the link down, the device revoked), unless the same device
//   takes it again by then, as it does for another display. The bot is told and goes on.
import { ERR, MOSS_ERR, SCREEN_BOT_PICTURE_MAX, SCREEN_BOT_PICTURE_SIDE, SCREEN_METHODS as M, type Caller, type ScreenBot } from "@waifucave/moss-protocol";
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

export interface BotScreensOptions {
  computer(): string;
  /** The device that watches a screen here through this stream (`ScreenHost.viewer`). */
  viewer(stream: string): string | undefined;
  changed(bot: string, now: ScreenBot | null): void;
  /** Tells the bot, where its conversation is. */
  tell(bot: string, input: DeliveredInput): Promise<unknown>;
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
  on: ScreenBot["on"];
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
  readonly #rows = new Map<string, Row>();
  readonly #holders = new Map<string, Holder>();
  /** What a session's running call is called, until it reaches the screen. */
  readonly #doing = new Map<string, string>();
  /** The picture that waits its turn, by bot. */
  readonly #next = new Map<string, { bytes: Uint8Array; pointer?: { x: number; y: number }; of?: string }>();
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

  /** A call of the session begins; `title` is what the bot calls it. */
  began(session: string, title: unknown): void {
    const said = sayable(title);
    if (said !== undefined) this.#doing.set(session, said);
    else this.#doing.delete(session);
  }

  /** An act of the bot was let through: on an app, or on the whole screen. */
  acted(bot: string, session: string, at: { on: ScreenBot["on"]; app?: string }): void {
    clearTimeout(this.#idle.get(session));
    this.#idle.delete(session);
    const had = this.#rows.get(bot), app = at.app?.slice(0, 80).toWellFormed() || undefined, doing = this.#doing.get(session);
    const same = had !== undefined && had.on === at.on && had.app === app;
    if (same && had.doing === doing && had.sessions.has(session)) return;
    const { app: _a, doing: _d, ...kept } = had ?? { on: at.on, sessions: new Set<string>() };
    // (The last picture stays until there is one of what it does now: it is still the newest it saw.)
    this.#rows.set(bot, { ...kept, on: at.on, ...(app === undefined ? {} : { app }), ...(doing === undefined ? {} : { doing }), sessions: kept.sessions.add(session) });
    this.#tell(bot);
  }

  /** The bot took a picture there. `pointer`: where its own pointer was in it, where that is known. */
  pictured(bot: string, bytes: Uint8Array, pointer?: { x: number; y: number }, of?: string): void {
    if (this.#blind || this.#closed || !this.#rows.has(bot)) return;
    this.#next.set(bot, { bytes, ...(pointer === undefined ? {} : { pointer }), ...(of === undefined ? {} : { of }) });
    void this.#take(bot);
  }

  /** What a call gave back to the bot: the newest picture in it, unless its looks were told of one by one. */
  answered(session: string, content: readonly unknown[]): void {
    const bot = this.#botOf(session), bytes = bot === undefined || this.#tells.has(session) ? undefined : lastPicture(content);
    if (bytes !== undefined) this.pictured(bot!, bytes);
  }

  /** OpenSky's word on one look or act (`LookNotice`). */
  looked(session: string, look: { app?: string; display?: number; pointer?: { x: number; y: number }; image?: string }): void {
    const bot = this.#botOf(session), row = bot === undefined ? undefined : this.#rows.get(bot);
    if (bot === undefined || row === undefined || this.#blind) return;
    this.#tells.add(session);
    const of = look.app ?? (look.display === undefined ? undefined : `display ${look.display}`);
    if (look.image !== undefined) return this.pictured(bot, Buffer.from(look.image, "base64"), look.pointer, of);
    const waits = this.#next.get(bot);
    // Its pointer in another app has no place in this one's picture.
    if (of !== (waits ?? row).of) return;
    if (waits !== undefined) this.#next.set(bot, { bytes: waits.bytes, ...(of === undefined ? {} : { of }), ...(look.pointer === undefined ? {} : { pointer: look.pointer }) });
    else if (!Bun.deepEquals(row.pointer, look.pointer)) {
      if (look.pointer === undefined) delete row.pointer; else row.pointer = look.pointer;
      this.#tell(bot);
    }
  }

  /** Its last call that ran is over; its turn may go on. */
  callOver(session: string): void {
    this.#doing.delete(session);
    if (this.#botOf(session) === undefined) return;
    clearTimeout(this.#idle.get(session));
    const timer = setTimeout(() => this.ended(session), this.o.idleMs ?? IDLE_MS);
    (timer as { unref?: () => void }).unref?.();
    this.#idle.set(session, timer);
  }

  #botOf(session: string): string | undefined {
    for (const [bot, row] of this.#rows) if (row.sessions.has(session)) return bot;
    return undefined;
  }

  /** The bot's use of the screen in this session is over. */
  ended(session: string): void {
    this.#doing.delete(session);
    this.#tells.delete(session);
    clearTimeout(this.#idle.get(session));
    this.#idle.delete(session);
    for (const [bot, row] of [...this.#rows]) {
      if (!row.sessions.delete(session) || row.sessions.size > 0) continue;
      this.#next.delete(bot);
      this.#told.delete(bot);
      // While the person has the screen the page keeps what it was taken from.
      if (this.#holders.has(bot)) continue;
      this.#rows.delete(bot);
      this.#tell(bot);
    }
  }

  /** No picture is taken in while this is true (the screen is being unlocked). */
  blind(on: boolean): void {
    this.#blind = on;
    if (on) this.#next.clear();
  }

  view(bot: string): ScreenBot | null {
    const row = this.#rows.get(bot);
    if (row === undefined) return null;
    return {
      bot, on: row.on, ...(row.app === undefined ? {} : { app: row.app }), ...(row.doing === undefined ? {} : { doing: row.doing }),
      ...(row.picture === undefined ? {} : { picture: row.picture.number }), ...(row.pointer === undefined ? {} : { pointer: row.pointer }),
      ...(this.#holders.has(bot) ? { taken: true as const } : {}),
    };
  }

  image(bot: string, after = 0): (Picture & { number: number }) | undefined {
    const p = this.#rows.get(bot)?.picture;
    return p === undefined || p.number === after ? undefined : p;
  }

  // ---- taken over

  held(bot: string | undefined): boolean { return bot !== undefined && this.#holders.has(bot); }

  take(device: string, bot: string, stream: string): void {
    if (this.o.viewer(stream) !== device) throw new MethodError(ERR.INVALID_REQUEST, "a screen is taken through the stream this device is watching it on", { code: "not_yours" });
    const had = this.#holders.get(bot);
    if (had !== undefined && had.device !== device) throw new MethodError(ERR.INVALID_REQUEST, "another of the person's devices has this screen", { code: "held" });
    clearTimeout(had?.timer);
    this.#holders.set(bot, { device, stream });
    if (had !== undefined) return;
    const row = this.#rows.get(bot);
    // Said before its call is ended, so the first thing it reads is why.
    this.#say(bot, { from: "note", label: SCREEN_LABEL, text: screenTakenText(this.o.computer()), by: { kind: "core" } });
    if (row !== undefined) this.o.stop([...row.sessions]);
    this.#tell(bot);
  }

  giveBack(device: string, bot: string): void {
    const h = this.#holders.get(bot);
    if (h === undefined) return;
    if (h.device !== device) throw new MethodError(ERR.INVALID_REQUEST, "this screen was taken by another device", { code: "not_yours" });
    this.#release(bot, "it was given back");
  }

  /** A watch of the screen ended, however it did. */
  watchEnded(stream: string): void {
    for (const [bot, h] of this.#holders) {
      if (h.stream !== stream || h.timer !== undefined) continue;
      h.timer = setTimeout(() => { if (this.#holders.get(bot) === h) this.#release(bot, "its watch ended"); }, this.o.againMs ?? AGAIN_MS);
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

  #release(bot: string, why: string): void {
    clearTimeout(this.#holders.get(bot)?.timer);
    this.#holders.delete(bot);
    if (this.#rows.get(bot)?.sessions.size === 0) this.#rows.delete(bot);
    this.o.log?.(`the screen went back to a bot (${why})`);
    this.#say(bot, { from: "notice", label: SCREEN_LABEL, text: screenGivenBackText(this.o.computer()) });
    this.#tell(bot);
  }

  /** One after the other, so that a take is never overtaken by its give-back. */
  #said: Promise<void> = Promise.resolve();
  #say(bot: string, input: DeliveredInput): void {
    this.#said = this.#said.then(async () => {
      try { await this.o.tell(bot, input); } catch (err) { this.o.log?.(`a bot wasn't told about its screen: ${err instanceof Error ? err.message : String(err)}`); }
    });
  }

  #tell(bot: string): void { if (!this.#closed) this.o.changed(bot, this.view(bot)); }

  /** The newest picture that waits, at most one in `PICTURE_MS`. */
  async #take(bot: string): Promise<void> {
    if (this.#busy.has(bot)) return;
    this.#busy.add(bot);
    const now = this.o.now ?? Date.now, gap = this.o.pictureMs ?? PICTURE_MS;
    try {
      for (;;) {
        const wait = (this.#told.get(bot) ?? Number.NEGATIVE_INFINITY) + gap - now();
        if (wait > 0) await Bun.sleep(wait);
        const next = this.#next.get(bot);
        if (next === undefined) return;
        this.#next.delete(bot);
        const small = await this.o.shrink(next.bytes).catch(() => undefined);
        const row = this.#rows.get(bot);
        if (small === undefined || row === undefined || this.#blind || this.#closed) continue;
        row.picture = { ...small, number: ++this.#number };
        if (next.pointer === undefined) delete row.pointer; else row.pointer = next.pointer;
        if (next.of === undefined) delete row.of; else row.of = next.of;
        this.#told.set(bot, now());
        this.#tell(bot);
      }
    } finally { this.#busy.delete(bot); }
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

/** The three calls. The device is the one the authenticated link says, never a param. */
export function botScreenHandlers(o: { screens: BotScreens; self?: () => string; deviceOf?: (ctx: MethodContext) => string | undefined }): Record<string, MethodHandler> {
  const asked = (p: { computer?: string }): void => { try { onlyHere(p.computer, o.self?.()); } catch (e) { throw new MethodError(ERR.INVALID_REQUEST, (e as Error).message, { code: "refused" }); } };
  const person = (ctx: MethodContext): void => {
    const c = ctx.caller as Caller;
    if (c.kind !== "user" && !(c.kind === "peer" && c.asKind === "user" && c.sessionId === undefined)) throw new MethodError(MOSS_ERR.NOT_THE_USER, "a bot's screen is shown to the person alone");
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
    [M.screenTake.name]: handler(M.screenTake, (p, ctx) => {
      const from = device(ctx);
      asked(p);
      o.screens.take(from, p.bot, p.stream);
      return { ok: true as const };
    }),
    [M.screenGiveBack.name]: handler(M.screenGiveBack, (p, ctx) => {
      const from = device(ctx);
      asked(p);
      o.screens.giveBack(from, p.bot);
      return { ok: true as const };
    }),
  };
}
