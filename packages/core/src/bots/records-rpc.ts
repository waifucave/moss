// The `bot.*` methods of bots as engine data (protocol `bots.ts`, `BOTS_METHODS`), served with records as the bots'
// source (`bots/source.ts`); with plugins as the source only `bot.move.status` is served, and the rest stay "not served
// yet". Owner: lane BT. The server checks roles, capabilities and `userOnly` before a handler runs; each handler that
// changes something checks the caller again (`requireUser`): a bot's or a plugin's call never counts as the person's.
import { BOT_PORTRAITS_MAX, BOTS_METHODS, type ChangeResult } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import type { DurableSessionHost } from "../sessions/durable-host";
import { mainSessionIdFor } from "../sessions/ids";
import { conversationPage } from "../sessions/conversation-page";
import { readsSealed } from "../sessions/wire";
import { handler, requireUser, type MethodHandler } from "../rpc/handler";
import { isPhoneCaller, requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import type { BotFigures } from "./figures";
import { PhoneBotCap } from "./phone-bot-cap";
import type { PluginBotSettings } from "./plugin-bot-settings";
import type { BotService } from "./service";

export interface BotRecordMethodsDeps {
  bots: BotService;
  host: Pick<DurableSessionHost, "history" | "length"> & Partial<Pick<DurableSessionHost, "shownEarlier" | "standing">>;
  /** Every plugin's bot-scoped settings for one bot, with their schema (`bot.pluginSettings`); without it, not served. */
  pluginSettingViews?: PluginBotSettings["views"];
  /** Whether the paired phone `device` may act on this computer now (`mayStartSessions` over the device registry's record of it).
   *  `bot.create` from a phone's connection (`remote`) is refused unless this says yes; without it none is let make a bot. */
  phoneMay?: PhoneMay;
  /** MOSS's home, where a phone's day count of made bots is kept (`transcripts/.phone-bot-creates.json`), and the clock that dates it.
   *  Without them a phone's create is refused: the cap can't be kept. */
  capHome?: { home: string; now: () => number; perDay?: number };
  /** The bots' characters, for a paired phone (`figures.ts`); without it, no bot has one there. */
  figures?: Pick<BotFigures, "figure" | "read">;
}

const SCAN_STEP = 200;

export function botRecordMethods(deps: BotRecordMethodsDeps): Record<string, MethodHandler> {
  const { bots, host } = deps;
  const M = BOTS_METHODS;
  const status: Record<string, MethodHandler> = {
    [M.botMoveStatus.name]: handler(M.botMoveStatus, async () => bots.moveStatus()),
  };
  const store = bots.records;
  if (store === undefined) return status;
  const cap = deps.capHome === undefined ? undefined : new PhoneBotCap(deps.capHome);
  const must = (id: string) => {
    if (!store.has(id)) throw new ContractError("not_found", `no bot ${id}`);
  };
  return {
    ...status,
    [M.botRecords.name]: handler(M.botRecords, async () => {
      // The pictures of very many bots would crowd the answer out of a phone's link: from there on a bot comes with its face alone.
      let room = BOT_PORTRAITS_MAX;
      return { bots: store.list().map((b) => {
        if (b.portrait === undefined || (room -= b.portrait.length) >= 0) return b;
        const { portrait: _portrait, ...rest } = b;
        return rest;
      }) };
    }),
    [M.botCreate.name]: handler(M.botCreate, async ({ name, instructions, model, effort, face }, ctx) => {
      const caller = requireUser(ctx, "make a bot");
      // A phone's call (the owner's decision of 2026-11-24): the same call, from a phone that is still paired with an answer key
      // now. It is the person's own act from that device, as the desktop's is from the app, with two limits the desktop doesn't have.
      requirePairedPhone(caller, deps.phoneMay, "make a bot");
      let taken: number | undefined;
      if (isPhoneCaller(caller)) {
        // A name, a model and what the bot should do, as the desktop's plus: anything else is refused, not dropped, so the app learns.
        const extra = [effort !== undefined && "effort", face !== undefined && "face"].filter((k) => k !== false);
        if (extra.length > 0) throw new ContractError("refused", `a phone makes a bot with a name, a model and instructions only; set the ${extra.join(" and ")} on the desktop`);
        if (cap === undefined) throw new ContractError("refused", "this engine can't count a phone's bots, so a phone can't make one here");
        taken = cap.take(caller.device!);
      }
      try {
        const bot = await bots.createBot({
          name, ...(instructions === undefined ? {} : { instructions }), ...(model === undefined ? {} : { model }),
          ...(effort === undefined ? {} : { effort }), ...(face === undefined ? {} : { face }),
        }, { kind: "user" });
        return { bot };
      } catch (err) {
        if (taken !== undefined) cap!.give(caller.device!, taken);
        throw err;
      }
    }),
    [M.botEdit.name]: handler(M.botEdit, async ({ id, patch }, ctx): Promise<ChangeResult> => {
      requireUser(ctx, "change a bot");
      must(id);
      await bots.editBot(id, patch);
      return { applied: true };
    }),
    [M.botRemove.name]: handler(M.botRemove, async ({ id }, ctx) => {
      requirePairedPhone(requireUser(ctx, "remove a bot"), deps.phoneMay, "archive a bot");
      await bots.archiveBot(id);
      return { ok: true as const };
    }),
    // The person's own client only (the method is `userOnly`; checked again here): the text they are about to edit.
    [M.botInstructionsGet.name]: handler(M.botInstructionsGet, async ({ id }, ctx) => {
      requireUser(ctx, "read a bot's instructions");
      must(id);
      return { text: store.instructions(id) };
    }),
    [M.botInstructionsSet.name]: handler(M.botInstructionsSet, async ({ id, text }, ctx): Promise<ChangeResult> => {
      const caller = requireUser(ctx, "change a bot's instructions");
      requirePairedPhone(caller, deps.phoneMay, "change a bot's instructions");
      must(id);
      await bots.editBot(id, { instructions: text });
      return { applied: true };
    }),
    // A paired phone's alone, and only while it is one: what a plugin's character looks like, and its files by their hashes.
    [M.botFigure.name]: handler(M.botFigure, async ({ bot }, ctx) => {
      requirePairedPhone(requireUser(ctx, "see a bot's character"), deps.phoneMay, "see a bot's character");
      must(bot);
      const figure = await deps.figures?.figure(bot);
      return figure === undefined ? {} : { figure };
    }),
    [M.botFigureRead.name]: handler(M.botFigureRead, async ({ bot, sha256, offset }, ctx) => {
      requirePairedPhone(requireUser(ctx, "see a bot's character"), deps.phoneMay, "see a bot's character");
      must(bot);
      if (deps.figures === undefined) throw new ContractError("not_found", "that isn't a file of this bot's character");
      return deps.figures.read(bot, sha256, offset);
    }),
    [M.botArchived.name]: handler(M.botArchived, async (_, ctx) => {
      if (isPhoneCaller(ctx.caller)) requirePairedPhone(ctx.caller, deps.phoneMay, "list archived bots");
      return { bots: bots.archivedBots() };
    }),
    [M.botRestore.name]: handler(M.botRestore, async ({ id }, ctx) => {
      requirePairedPhone(requireUser(ctx, "bring a bot back"), deps.phoneMay, "bring a bot back");
      return { bot: await bots.restoreBot(id) };
    }),
    // One page of a bot's one conversation, newest last: its main session's history, read back from `before` until the
    // page holds `limit` events. A reader other than the person's own app and devices gets cards without their sealed
    // parts.
    [M.botConversation.name]: handler(M.botConversation, async ({ id, before, limit }, ctx) => {
      must(id);
      // A bot listed before its conversation's copy is here: nothing to show yet.
      if (bots.awaitingBot(id)) return { session: mainSessionIdFor(id), events: [], hasMore: false };
      const session = bots.mainSession(id);
      const stands = host.standing?.(session), opts = { kind: "bot" as const, sealed: !readsSealed(ctx.caller), ...(stands === undefined ? {} : { stands }) };
      // What this computer set aside and waits to be copied back is shown after the log's own (`conversationPage`).
      // A phone draws none of a turn's work here: hundreds of calls after the last message must not leave its page without one. Everybody
      // else gets the log as it is.
      const { events: page, hasMore } = conversationPage(host, session, { ...(before === undefined ? {} : { before }), limit, reach: isPhoneCaller(ctx.caller) }, opts, SCAN_STEP);
      return { session, events: page as Record<string, unknown>[], hasMore };
    }),
    ...(deps.pluginSettingViews === undefined ? {} : {
      [M.botPluginSettings.name]: handler(M.botPluginSettings, async ({ id }) => {
        must(id);
        return { plugins: await deps.pluginSettingViews!(id) };
      }),
    }),
    [M.botSummaries.name]: handler(M.botSummaries, async () => ({ summaries: bots.summaries() })),
    [M.botOrder.name]: handler(M.botOrder, async () => ({ order: bots.order() })),
    [M.botSetOrder.name]: handler(M.botSetOrder, async ({ order }, ctx) => {
      requireUser(ctx, "put the bots in order");
      return { order: bots.setOrder(order) };
    }),
    [M.botMarkRead.name]: handler(M.botMarkRead, async ({ id, at }, ctx) => {
      requireUser(ctx, "mark a bot's conversation read");
      bots.markRead(id, at);
      return { ok: true as const };
    }),
  };
}
