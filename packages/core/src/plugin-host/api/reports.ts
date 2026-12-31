// A plugin can account for its own work and maintain a few current conditions in the bell.
// Neither grants it a read of Usage or of anyone's notices. Nothing passes through a system notifier.
import { createHash } from "node:crypto";
import { z } from "zod";
import { BotId, PRIVATE_CHATS_USAGE, SessionId, type SessionView } from "@waifucave/moss-protocol";
import { ContractError } from "../../contracts/common";
import type { EngineNoticeStore } from "../../engine-notices/store";
import { mainSessionIdFor } from "../../sessions/ids";
import type { UsageLedger } from "../../usage/ledger";
import type { ApiHandlers } from "./router";

const charge = z.strictObject({
  id: z.string().min(1).max(200), label: z.string().trim().min(1).max(60).regex(/^[\p{L}\p{N} ._-]+$/u),
  session: SessionId.optional(), bot: BotId.optional(), costUsd: z.number().finite().nonnegative().optional(), reported: z.boolean().optional(),
});
const matter = z.strictObject({ key: z.string().trim().min(1).max(200), text: z.string().trim().min(1).max(400).optional() });
const tag = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);

export function reports(s: {
  now(): number;
  ledger(): Partial<Pick<UsageLedger, "add">>;
  sessionOf(id: string): SessionView;
  notices: EngineNoticeStore | undefined;
}): ApiHandlers {
  return {
    recordCost: ({ pluginId }, [input]) => {
      const row = charge.safeParse(input);
      if (!row.success) throw new ContractError("invalid", "Give this charge an id, a short label and, when known, its cost in dollars.");
      const { id, label, session, bot, costUsd, reported } = row.data;
      const owner = session ?? (bot === undefined ? undefined : mainSessionIdFor(bot));
      const view = owner === undefined ? undefined : s.sessionOf(owner);
      if (bot !== undefined && view?.bot !== bot) throw new ContractError("invalid", "That session belongs to another bot.");
      const ledger = s.ledger();
      if (!ledger.add) throw new ContractError("not_yet", "Usage isn't ready yet.");
      const priv = view?.private === true, at = s.now();
      ledger.add([{
        source: "moss", provider: "plugin:" + tag(pluginId), model: label,
        dedupe: "plugin:" + tag(pluginId) + ":" + tag(id),
        at: priv ? new Date(at).setHours(0, 0, 0, 0) : at,
        ...(owner === undefined ? {} : { session: priv ? PRIVATE_CHATS_USAGE : owner }),
        ...(view?.bot === undefined || priv ? {} : { bot: view.bot }),
        inputTokens: 0, outputTokens: 0, ...(costUsd === undefined ? {} : { costUsd, ...(reported === true ? { reportedUsd: costUsd } : {}) }),
      }]);
    },
    bell: ({ pluginId }, [input]) => {
      const problem = matter.safeParse(input);
      if (!problem.success) throw new ContractError("invalid", "Give the bell a key and a short sentence, or just the key to clear it.");
      const store = s.notices;
      if (!store) throw new ContractError("not_yet", "The notification panel isn't ready yet.");
      const { key, text } = problem.data;
      const prefix = "plugin." + tag(pluginId) + ".", kind = prefix + tag(key);
      if (text === undefined) return store.ended(kind);
      if (!store.stands(kind) && (store.countStanding(prefix) >= 8 || store.countStanding("plugin.") >= 40)) {
        throw new ContractError("refused", "Settle an earlier notice before adding another.");
      }
      store.stand({ kind, text }, { of: kind });
    },
  };
}
