// Who works with this environment's whole screen now (`computers.screenUse`, `computers_screen_use_changed`): its pictures and the person's own mouse and
// keyboard, as opposed to one app used in the background (at-work.ts lists both, for the menu bar's sign). The two apps hear of it: the window that shows such
// a conversation goes small in a corner meanwhile, so that it isn't in the way and the person still follows the work.
//
// * **It begins** with the first look or act the person's answer lets through (app-access.ts), and that first one waits `ROOM_MS`, so that the window is small
//   before the picture is taken.
// * **It ends** with the session's turn, with the session and with OpenSky's process, at once; else `IDLE_MS` after its last call that used the screen, so the
//   window doesn't jump while the model thinks.
// * In memory alone, and of this environment alone.
//
// OpenSky draws a sign at the top of the screen meanwhile that names who works, with a Stop of its own (its pill.mjs). MOSS says with each call who that is
// and in what colour (`whoOnScreen`), and that the use is over (`notifications/opensky/screen-ended`);
// the person's press on that Stop comes back as `StoppedNotice`, and ends the turn as the chat's Stop does. OpenSky has ended the call by then and refuses the
// session's next ones until it hears that the use is over.
import { z } from "zod";
import { APP_METHODS, COMPUTERS_METHODS as M, type BotFace, type ScreenUse } from "@waifucave/moss-protocol";
import { completeFace } from "../bots/face";
import { ACCESS_VERSION } from "./app-access";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";

/** OpenSky's question about the small window (its access.mjs, `aside`), before a picture of the whole screen and before an act that would land in a window of
 *  MOSS's: what this side says that it takes, and the question. */
export const ASIDE_TAKES = { aside: true, stopped: true } as const;
export const StoppedNotice = z.object({ version: z.literal(ACCESS_VERSION), kind: z.literal("stopped"), session: z.string().min(1).max(256) });
/** OpenSky's names for who works, in a call's `_meta`, and for a card of MOSS's at the top of the screen that its sign goes below (`computers.screenCard`: no app of this version has one). */
export const WHO_META = "opensky/who";
export const SCREEN_CARD = "notifications/opensky/screen-card";

/** The sign's colours: a coding session's blue (the owner, 2026-12-26: this sign alone is blue), and a bot's as its own bubbles have it (`bubbleFill` in MOSS's
 *  conversation); OpenSky makes one darker where white words need it. A black bot is white in dark. */
const SESSION_COLOUR = "#1767D2";
const BOT_COLOURS: Readonly<Record<string, string>> = {
  gold: "#A97715", coral: "#EC421E", sky: "#1981E7", mint: "#2E906A", violet: "#8B68EE", lagoon: "#198E97", lime: "#708A27", orchid: "#BE54CE", ember: "#D15F0C", iris: "#5F70E2",
};

/** Whom the sign names: the bot, or MOSS for a coding session. */
export function whoOnScreen(bot?: { name: string; face?: BotFace }, pointer?: boolean): { name: string; color: string; darkColor?: string; pointer?: false } {
  const hidden = pointer === false ? { pointer: false as const } : {};
  if (bot === undefined) return { name: "MOSS", color: SESSION_COLOUR, ...hidden };
  const { color } = completeFace(bot.name, bot.face);
  const own = BOT_COLOURS[color] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : undefined);
  return { name: bot.name, ...(own === undefined ? { color: "#141414", darkColor: "#FAFAFA" } : { color: own }), ...hidden };
}
export const AsideQuestion = z.object({ version: z.literal(ACCESS_VERSION), kind: z.literal("aside"), session: z.string().min(1).max(256), points: z.array(z.tuple([z.number().finite(), z.number().finite()])).max(4).optional() });
export type AsideQuestion = z.infer<typeof AsideQuestion>;
/** How long an app may take for it. */
const ASIDE_MS = 2_000;

/** `open`: the display is on and the screen isn't locked. For an act that the lock refuses no window makes room, and no app is asked.
 *  Every app here is asked (an older one doesn't know the question): `accept` with the window's number when one of them has a small window now. */
export async function asideAnswer(q: AsideQuestion, asks: readonly ((method: string, params: unknown, ms: number) => Promise<unknown>)[], open: () => Promise<boolean>): Promise<"decline" | { accept: { window?: number } }> {
  if (!(await open())) return "decline";
  const said = await Promise.all(asks.map((ask) => ask("app.window.aside", { points: q.points ?? [] }, ASIDE_MS).then((r) => APP_METHODS.appWindowAside.result.safeParse(r).data, () => undefined)));
  const has = said.find((r) => r?.small === true);
  return has === undefined ? "decline" : { accept: has.window === undefined ? {} : { window: has.window } };
}

/** How long the screen counts as in use after the last call that used it, while the turn goes on. */
export const IDLE_MS = 30_000;
/** How long the first use waits for the window to be small. */
export const ROOM_MS = 400;

interface Row { view: ScreenUse; timer?: ReturnType<typeof setTimeout> }

export class ScreenUseList {
  readonly #rows = new Map<string, Row>();
  /** When each took the screen first in the turn that runs: kept over a pause. */
  readonly #since = new Map<string, number>();
  constructor(private readonly o: { now(): number; small(): boolean; changed(now: { list: ScreenUse[]; small: boolean }): void; idleMs?: number; roomMs?: number }) {}

  now(): { list: ScreenUse[]; small: boolean } { return { list: [...this.#rows.values()].map((r) => ({ ...r.view })), small: this.o.small() }; }

  /** `session`: the conversation as app-access.ts keys it; `view.session` its own id. Resolves when the use may go on. */
  async used(session: string, who: Omit<ScreenUse, "since">): Promise<void> {
    const had = this.#rows.get(session), since = this.#since.get(session) ?? this.o.now(), view = { ...who, since };
    this.#since.set(session, since);
    clearTimeout(had?.timer);
    this.#rows.set(session, { view });
    if (had !== undefined && Bun.deepEquals(had.view, view)) return;
    this.told();
    if (had === undefined && this.o.small()) await Bun.sleep(this.o.roomMs ?? ROOM_MS);
  }

  /** The session's last call that ran is over; its turn may go on. */
  callOver(session: string): void {
    const row = this.#rows.get(session);
    if (row === undefined) return;
    clearTimeout(row.timer);
    row.timer = setTimeout(() => { if (this.#rows.get(session) === row) this.#letGo(session); }, this.o.idleMs ?? IDLE_MS);
    (row.timer as { unref?: () => void }).unref?.();
  }

  /** Its turn, or the session itself, is over. */
  ended(session: string): void {
    this.#since.delete(session);
    this.#letGo(session);
  }

  #letGo(session: string): void {
    const row = this.#rows.get(session);
    if (row === undefined) return;
    clearTimeout(row.timer);
    this.#rows.delete(session);
    this.told();
  }

  /** The process that worked for these conversations (by their own ids) is gone. */
  gone(ids: readonly string[]): void {
    for (const [session, row] of [...this.#rows]) if (ids.includes(row.view.session)) this.ended(session);
  }

  /** The apps hear it: who, and the person's switch as it stands. */
  told(): void { this.o.changed(this.now()); }
}

export function screenUseMethods(use: Pick<ScreenUseList, "now">, card: (at: { x: number; y: number; width: number; height: number } | null) => void): Record<string, MethodHandler> {
  return {
    [M.computersScreenCard.name]: handler(M.computersScreenCard, (p, ctx) => {
      requireUser(ctx, "say where a card stands");
      card(p.card);
      return { ok: true as const };
    }),
    [M.computersScreenUse.name]: handler(M.computersScreenUse, (_p, ctx) => {
      requireUser(ctx, "read who works with the screen");
      return use.now();
    }),
  };
}
