// A bot's conversation with its person as its tools reach it (`tools.ts`): the session host and the bot service behind one small door.
import type { SessionRecord } from "../../contracts/session-host";
import type { DurableSessionHost } from "../../sessions/durable-host";
import type { BotService } from "../service";
import { messageOf, type BotMessage } from "./ledger";
import type { PersonMessages } from "./tools";

export function personMessages(parts: () => { host: DurableSessionHost; bots: Pick<BotService, "readUpTo"> }): PersonMessages {
  return {
    say: (session, m) => parts().host.say(session, m),
    unsaid: (session) => { parts().host.unsaid(session); },
    change: (session, message, text) => parts().host.changeSaid(session, message, text),
    react: async (session, message, emoji) => { await parts().host.react(session, { message, emoji, by: "bot" }); },
    message: (session, id) => parts().host.message(session, id),
    wayBefore: (session) => parts().host.wayBefore(session),
    latest: (session) => parts().host.latestMessage(session),
    meanwhile: (session) => parts().host.meanwhile(session),
    log: (session) => {
      const { host } = parts(), stands = host.standing(session) ?? ((m: BotMessage) => m);
      return { length: () => host.length(session), read: (from, to) => host.history(session, { afterSeq: from - 1, limit: to - from }), stands };
    },
    seenUpTo: (session) => {
      const { host, bots } = parts(), bot = host.get(session)?.bot;
      const at = Math.max(bot === undefined ? -1 : bots.readUpTo(bot) ?? -1, host.personAt(session) - 1);
      return at < 0 ? undefined : at;
    },
  };
}

/** The records with each message as it stands now, for whoever is told the conversation again from the log: corrected words, nothing that was taken back. */
export function recordsAsTheyStand(records: readonly SessionRecord[], stands: ((m: BotMessage) => BotMessage) | undefined): SessionRecord[] {
  if (stands === undefined) return [...records];
  return records.flatMap((r) => {
    const m = messageOf(r), now = m === undefined ? undefined : stands(m);
    if (now?.takenBack === true) return [];
    return now?.edited === undefined || r.type !== "driver" ? [r] : [{ ...r, event: { ...r.event, text: now.text } }];
  });
}
