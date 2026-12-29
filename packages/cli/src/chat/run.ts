// `moss` alone, connected: the bots in the person's own order with the default one first, a conversation followed live from
// its newest page, and the person's message, answer and stop, each the call MOSS's window makes. Nothing is kept here.
import { randomUUID } from "node:crypto";
import { arrangeBots, type OrderOfBots } from "@waifucave/moss-protocol/bot-order";
import type { DeviceConn } from "../device-cli";
import { cardShown, opened, PLACES_END, type Event } from "./model";
import type { Bot, Door } from "./app";
import { t } from "../words";

const PAGE = 200;

type Record_ = { id: string; name: string | { en?: string }; mainSession: string; madeBy?: { kind?: string } };

/** Colour and marks only where the terminal has them and the person didn't turn them off (no-color.org). */
export const hasStyle = (env: Record<string, string | undefined>): boolean => (env.NO_COLOR ?? "") === "" && env.TERM !== "dumb";

export async function chatDoor(conn: DeviceConn, onClosed: (fn: () => void) => void): Promise<Door> {
  const { bots } = await conn.request<{ bots: Record_[] }>("bot.records", {});
  const { order } = await conn.request<{ order: OrderOfBots }>("bot.order", {}).catch(() => ({ order: { pinned: [], others: [] } as OrderOfBots }));
  const by = arrangeBots(bots.map((b) => ({ ...b, name: typeof b.name === "string" ? b.name : b.name.en ?? b.id })), order), all = [...by.pinned, ...by.others];
  const first = all.findIndex((b) => b.madeBy?.kind === "default");
  if (first > 0) all.unshift(...all.splice(first, 1));
  await conn.request("events.subscribe", { areas: ["sessions"] });

  let session: string | undefined, hear: ((e: Event) => void) | undefined, cardsChanged: (() => void) | undefined, waits = "";
  conn.onEvent((e) => {
    if (e.type === "session_changed") {
      const s = e.session as { id?: string; needsYou?: { cards?: number } } | undefined;
      if (s === undefined || s.id !== session) return;
      const now = `${s.id} ${s.needsYou?.cards ?? 0}`;
      if (now !== waits) { waits = now; cardsChanged?.(); }
      return;
    }
    if (e.sessionId === session && session !== undefined) hear?.(e);
  });

  return {
    bots: all.map((b): Bot => ({ id: b.id, name: b.name, session: b.mainSession })),
    async open(bot, heard) {
      if (session !== undefined && session !== bot.session) await conn.request("session.detach", { id: session }).catch(() => {});
      session = bot.session;
      hear = heard;
      waits = "";
      const page = await conn.request<{ events: Event[] }>("bot.conversation", { id: bot.id, limit: PAGE });
      const seq = page.events.reduce((n, e) => (typeof e.seq === "number" && e.seq > n && e.seq < PLACES_END ? e.seq : n), -1);
      await conn.request("session.attach", { id: bot.session, ...(seq >= 0 ? { since: seq } : {}) });
      const { session: now } = await conn.request<{ session: { status?: string } }>("session.get", { id: bot.session });
      return opened(page.events, now.status === "prompting" || now.status === "cancelling");
    },
    async send(bot, text) { await conn.request("session.send", { id: bot.session, message: { text, clientMessageId: randomUUID() } }); },
    async answer(bot, callId, answers) { await conn.request("session.answer", { id: bot.session, callId, answers: answers ?? {}, ...(answers === undefined ? { skipped: true } : {}) }); },
    async stop(bot) { await conn.request("session.interrupt", { id: bot.session }); },
    // An older engine reads a terminal no card: the count alone says that one waits.
    async cards(bot) {
      const r = await conn.request<{ cards: Event[] }>("card.list", {});
      return r.cards.filter((c) => c.session === bot.session).flatMap((c) => cardShown(c, c.bot === bot.id ? bot.name : undefined) ?? []);
    },
    onCards(changed) { cardsChanged = changed; },
    onLost(lost) { onClosed(lost); },
  };
}

/** Draws the chat until the person leaves; the exit code. */
export async function runChat(o: { connect(closed: () => void): Promise<DeviceConn>; out(line: string): void; env: Record<string, string | undefined> }): Promise<number> {
  let lost: (() => void) | undefined, over = false;
  const conn = await o.connect(() => { if (!over) lost?.(); });
  try {
    const door = await chatDoor(conn, (fn) => { lost = fn; });
    if (door.bots.length === 0) { o.out(t("cli.chat.noBot")); return 1; }
    const [{ render }, { createElement }, { ChatApp }] = await Promise.all([import("ink"), import("react"), import("./app")]);
    let code = 0;
    const ui = render(createElement(ChatApp, { door, style: hasStyle(o.env), leave: (n: number) => { code = n; ui.unmount(); } }), { exitOnCtrlC: false });
    await ui.waitUntilExit();
    return code;
  } finally { over = true; conn.close(); }
}
