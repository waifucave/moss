// MOSS protocol area: usage (spec §12 "Usage tracking", §5.8). Owner: lane D (`packages/core/src/usage/`); the
// usage views are lane G's. Pinned by lane B at M0.
//
// The core counts MOSS's own turns. Each computer reads its own apps' usage (Codex, Claude Code, OpenCode,
// Antigravity) and syncs append-only rows to the main. The readers take only numbers, never content. Plugins with
// `usage.read` read rows and plan readings.
import { z } from "zod";
import { utf16 } from "./strings";
import { BotId, ComputerName, Cursor, SessionId, Timestamp } from "./common";
import { coreEvent, defineEvent, defineMethod } from "./rpc";

export const UsageSource = z.enum(["moss", "codex", "claude-code", "opencode", "antigravity"]);
export type UsageSource = z.infer<typeof UsageSource>;

/** What private chats (`SessionView.private`) used stands under this in place of a session, at the start of its day: the amount, and nothing that
 *  says which chat or when. Grouped by source it is a group of its own beside `moss`. */
export const PRIVATE_CHATS_USAGE = "private-chats";

export const UsageRow = z.object({
  /** Unique per computer: `<computer>:<n>`, so rows synced from several computers never clash. */
  id: utf16(200, 1),
  computer: ComputerName,
  source: UsageSource,
  at: Timestamp,
  provider: utf16(128).optional(),
  model: utf16(200).optional(),
  bot: BotId.optional(),
  session: SessionId.optional(),
  /** `own`: a bot's turn nobody asked for (its first words, and until 2026-12-29 its looks for something to do). */
  kind: z.enum(["own"]).optional(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  /** Absent for a subscription or an unpriced model. */
  costUsd: z.number().nonnegative().optional(),
  /** The sum is what a service was expected to cost before it was asked, and its answer hasn't come (or never will). */
  estimate: z.literal(true).optional(),
  /** The part of `costUsd` that the provider or the program itself reported. The rest, all of it without this, MOSS reckoned from a price list. */
  reportedUsd: z.number().nonnegative().optional(),
  /** Without a cost because it comes with a plan the person has: nobody bills it. */
  inPlan: z.literal(true).optional(),
});
export type UsageRow = z.infer<typeof UsageRow>;

/** A plan reading from one of the user's own apps, by its own install (the inherited plan usage readers). */
export const PlanReading = z.object({
  /** The `usage.sources` entry that read it (`codex`, `claude-code`, any a plugin brings). */
  source: utf16(64, 1),
  computer: ComputerName,
  plan: utf16(128),
  window: utf16(32),
  usedPercent: z.number().min(0).max(1000),
  resetsAt: Timestamp.optional(),
  readAt: Timestamp,
  /** The source's one plain sentence about it, where there is something to say (its share is smaller today). */
  note: utf16(200).optional(),
});
export type PlanReading = z.infer<typeof PlanReading>;

/** Why one of the person's apps has nothing new to show. */
export const PlanWait = z.object({
  /** Its `usage.sources` entry. */
  source: utf16(64, 1),
  computer: ComputerName,
  /** `not-opened`: macOS still has to ask the person about it before its first start, so MOSS doesn't start it; read by itself once they have
   *  opened it. `slow`: it ran out of time again and again, and is asked again at `nextAt`, or at once by `opened`. */
  why: z.enum(["not-opened", "slow"]),
  nextAt: Timestamp.optional(),
});
export type PlanWait = z.infer<typeof PlanWait>;

const Read = { roles: ["app", "cli", "remote", "layer"] as const, capability: "usage.read" };

export const USAGE_METHODS = {
  usageRows: defineMethod({
    name: "usage.rows", owner: "D", ...Read,
    params: z.object({
      since: Timestamp, until: Timestamp.optional(), computer: ComputerName.optional(), source: UsageSource.optional(),
      /** One bot's rows, or one session's (§12: MOSS's turns count per bot and per session). */
      bot: BotId.optional(), session: SessionId.optional(),
      cursor: Cursor.optional(), limit: z.number().int().min(1).max(10_000).optional(),
    }),
    result: z.object({ rows: z.array(UsageRow), next: Cursor.optional() }),
    doc: "Usage rows of one environment (`computer`; this one's without it), oldest first.",
  }),
  usagePlans: defineMethod({
    name: "usage.plans", owner: "D", ...Read,
    params: z.object({ /** Another environment's own; without it, this one's. */ computer: ComputerName.optional(),
      /** The person opened the page just now: an app that waits after time-outs is asked at once. Never by what asks again by itself. */
      opened: z.literal(true).optional() }), result: z.object({
      /** The windows running now. */
      readings: z.array(PlanReading),
      /** The last known windows that are over: how full each was when it was read (`readAt`), never how full it is. */
      last: z.array(PlanReading).optional(),
      /** The apps that are here and whose plan was never read, by their `usage.sources` entry. */
      unread: z.array(utf16(64, 1)).optional(),
      /** The apps that wait for something, those without a plan too. One never read is in `unread` as well, for a client from before this. */
      waits: z.array(PlanWait).optional(),
    }),
    doc: "The latest plan reading of each of the user's apps on one environment, and apart from it what was last known of a window that is over.",
  }),
  usageSummary: defineMethod({
    name: "usage.summary", owner: "D", roles: ["app", "cli", "remote", "layer"], capability: "usage.read",
    params: z.object({
      from: Timestamp, to: Timestamp,
      /** Another environment's own; without it, this one's. */
      computer: ComputerName.optional(),
      /** `day` is the date in `timeZone`; a row with no bot, session or kind groups under `-`; by source, private chats are `private-chats`. */
      groupBy: z.enum(["source", "model", "bot", "computer", "day", "session", "kind"]),
      bot: BotId.optional(), session: SessionId.optional(),
      /** With `day`: the zone of the one who looks (an IANA name, `Europe/Berlin`), whose midnights part the days. Without it, the environment's own. */
      timeZone: utf16(64, 1).optional(),
    }),
    result: z.object({
      groups: z.array(z.object({
        key: utf16(256),
        inputTokens: z.number().int().nonnegative(),
        outputTokens: z.number().int().nonnegative(),
        costUsd: z.number().nonnegative().optional(),
        /** The part of `costUsd` that was reported, not reckoned, as a row's is. */
        reportedUsd: z.number().nonnegative().optional(),
        /** All of it that has no cost comes with a plan the person has, and nothing in it was paid for: no price is missing. */
        inPlan: z.literal(true).optional(),
        /** By model, over all bots: how fast it usually answers them here. The medians of the last four weeks, whatever the period asked for, and how many answers they rest on. */
        speed: z.object({
          tokensPerSecond: z.number().positive().optional(),
          /** From the request to the first word of its answer. */
          firstWordMs: z.number().int().nonnegative().optional(),
          answers: z.number().int().positive(),
        }).optional(),
      })),
    }),
    doc: "Totals over a period, grouped, for the usage views.",
  }),
} as const;

export const UsageChangedEvent = coreEvent("usage_changed", { since: Timestamp });
export const PlanAlarmEvent = coreEvent("plan_alarm", { reading: PlanReading, threshold: z.number().min(0).max(1000) });

export const USAGE_EVENTS = {
  usageChanged: defineEvent({
    type: "usage_changed", owner: "D", ...Read, schema: UsageChangedEvent,
    fixture: { type: "usage_changed", ts: 1781270000000, since: 1781269000000 },
    doc: "New usage rows arrived; views re-read from `since`.",
  }),
  planAlarm: defineEvent({
    type: "plan_alarm", owner: "D", roles: ["app", "remote"], schema: PlanAlarmEvent,
    fixture: { type: "plan_alarm", ts: 1781270000000, threshold: 90, reading: { source: "codex", computer: "Studio", plan: "pro", window: "5h", usedPercent: 91.5, resetsAt: 1781280000000, readAt: 1781270000000 } },
    doc: "A plan reading crossed an alarm the user set.",
  }),
} as const;
