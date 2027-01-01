// The plugin API's areas over other lanes' services (the coordinator's ruling: lane B serves them, so the capability
// gate and the caller rules stay in one place): `conversation.*` on lane D's durable session host, `bots.*` on D's bot
// side, `computers.*` on lane J's computer registry and holds, `devices.*` on lane H's device registry, `files.*` on J's
// folder tree, `terminal.*` on J's terminals. The router (`router.ts`) has checked the capability and where the call
// may be made before a handler runs; a handler acts as the call's caller, the one the core bound (R7), and never as
// the user unless the call came through the app's layer path (`plugin.layer.api`).
//
// The services start after the plugin host (the bot side and the computer node come up with the links, `daemon-parts`),
// so each is read when a call arrives: a call whose service isn't running here is refused with why, and one whose service is still
// coming up with `not_yet` (the router holds such a call from a page, and every watch, until it is).
//
// * `conversation.*`: list, get and history are D's `session.*` reads, with the sealed rule for the caller; `follow`
//   replays from `since` and then streams, as `session.attach` does; `note` and `send` post into the session as the
//   plugin (D's `session.post`), into a reachable session only. `answer` has no service on main yet: refused.
//   Sealed parts and transient events are judged for the plugin itself, whatever process or caller the call came with
//   (#334's review). `conversation.*` and `bots.*` reach every bot once granted: there is no per-bot grant yet.
// * `bots.*`, `devices.*`: the services' own views; a watch gets each changed view (a removal carries none).
// * Limits: a plugin has at most WATCHES_PER_PLUGIN watches open across the areas; a note or message is at most
//   MESSAGE_MAX characters; `files.grep` returns at most GREP_LIMIT_MAX matches; a terminal's size is 2 to 1000 columns
//   and rows.
// * `computers.*`, `files.*`: J's adapters (`computers/api.ts`); files are always the plugin's, fenced by the tree.
// * `terminal.*`: a terminal opened by a plugin is that plugin's, and only it resizes, reads or closes it. Nothing the
//   plugin chooses is written to it: its input is the user's own key presses and pastes, which the app hands over.
//   Its output reaches a component as the `terminal_output` core event for the app, carrying the opener's `pluginId`
//   so the app delivers it to that plugin's layer only (a listener can't cross the layer path), and a host half's
//   `onData` listener directly. A plugin's terminals close when it stops or is removed (`forget`).
import type { grantFiles } from "../../fence/plugin-grants";
import { foldTitle, ROUTINE_FIRE_PAYLOAD_MAX, type SessionName, type SessionNews } from "@waifucave/moss-plugin-sdk";
import { dataKindOfSession, topPluginIdOf, USAGE_METHODS, type BotView, type DataKind, type Caller, type DeviceView, type PlanReading, type SessionView } from "@waifucave/moss-protocol";
import { reports } from "./reports";
import type { EngineNoticeStore } from "../../engine-notices/store";
import type { UsageLedger } from "../../usage/ledger";
import { cameFrom } from "../../routines/not-run";
import { listMemory, readMemory } from "../../bots/memory";
import { botPaths } from "../../bots/paths";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { ContractError, isContractError, type Unsubscribe } from "../../contracts/common";
import { plainText } from "../../bots/service";
import type { BotSide } from "../../bots/wiring";
import { browserApiHandlers } from "../../browser/api-handlers";
import type { BrowserService } from "../../browser/service";
import { computersApiRoutes, filesApiRoutes, filesWatch, type ApiRoute } from "../../computers/api";
import type { ComputerNode } from "../../computers/node";
import { ownEngineCommand, withOwnCommand } from "../../computers/own-command";
import { deviceView, mainForList } from "../../devices/rpc";
import type { DeviceLinks } from "../../links/node";
import type { TerminalOutput } from "../../tree/terminals";
import { oneLine } from "../../runtime-sdk/turn-loop/input";
import { refuseWithoutPlugin, servedSession, withoutPlugin } from "../../sessions/plugin-serves";
import type { PluginRegistry } from "../../contracts/plugin-registry";
import { conversationPage } from "../../sessions/conversation-page";
import { projectRecord, projectRecords, readsSealed, transientFor, type WireEvent } from "../../sessions/wire";
import { listenerArg, stringArg, type ApiCallContext, type ApiHandler, type ApiHandlers } from "./router";

/** Where each service is, read when a call arrives (undefined while it isn't running here). */
export interface AreaServices {
  bots(): BotSide | undefined;
  /** While these services are still coming up: settles when their start has ended. Undefined once it has. */
  starting?(path?: string): Promise<unknown> | undefined;
  /** While agents reattach the snapshot can be read. A watch still opens on the live service. */
  restoredSessions?(): Pick<BotSide["host"], "list"> | undefined;
  node(): ComputerNode | undefined;
  /** Brings the conversation of a session that is only listed here, which the person opens in a page (`KeptThere.whole`). */
  whole?(session: string): Promise<void>;
  links(): DeviceLinks | undefined;
  /** The MOSS Browser (the bundled Browser tool's `browser.*`), once the daemon's parts have started it. */
  browser?(): BrowserService | undefined;
  /** Public page reads use the browser's availability and the same web rules and audit as a public fetch. */
  pageAvailable?(): boolean;
  pageOwner?(plugin: string, id: string, url: string): string | undefined;
  dangerousAdded?(): readonly string[];
  audit?(line: Record<string, unknown>): void;
  /** The Browser tool drove a tab (`browser.open`, `navigate`, `screenshot`, `cdp`): its live picture follows (`browser/picture-bridge.ts`). */
  browserDrives?(ctx: ApiCallContext, tabId: string): void;
  /** Sends a core event to the app's connections (a layer's terminal output). */
  emitToApp?(event: { type: string; [key: string]: unknown }): void;
  now?(): number;
  /** The files the user picked in a plugin's page (`grant:<uuid>` paths, `fence/plugin-grants.ts`): its host half's
   *  `files.*` on them, and `files.path`. Absent: such a path is refused. */
  grants?(): ReturnType<typeof grantFiles> | undefined;
  /** `usage.*`: lane D's ledger (with the bot side) and this computer's plan readings, each absent where not running. */
  notices?: EngineNoticeStore;
  usage?(): { ledger?: Pick<UsageLedger, "rows" | "summary" | "watch"> & Partial<Pick<UsageLedger, "add">>; plans?(): Promise<PlanReading[]> };
  /** The plugins as they are now, for whether a session has the one that calls (`withoutPlugin`). Left out: the calling plugin's own record alone. */
  plugins?: Pick<PluginRegistry, "get" | "watch">;
  /** The MOSS home (`memory.*` reads `<home>/bots/<bot>/memory/`). */
  home?: string;
}

const HISTORY_PAGE_MAX = 500;
const HISTORY_SCAN_STEP = 500;
const REPLAY_PAGE = 500;
/** A follow replays at most this many of the latest events (older ones are `history`'s). */
export const REPLAY_MAX = 10_000;
export const WATCHES_PER_PLUGIN = 32;
/** A page of a routine's runs, at most (the `routine.runs` method's own cap). */
export const ROUTINE_RUNS_MAX = 200;
/** A page of usage rows, at most, and the usage watches one plugin may hold. */
export const USAGE_ROWS_MAX = 1000;
export const USAGE_WATCHES_PER_PLUGIN = 8;
export const MESSAGE_MAX = 16_000;
export const GREP_LIMIT_MAX = 1000;
/** Output held while a terminal opens, before its id is known, in characters (any terminal's; ours is kept, the rest
 *  let go). Past it only exits are held, without their data. */
export const EARLY_OUTPUT_BYTES = 1_000_000;

/** A size in columns or rows, as the peer schema takes it: an integer from 2 to 1000. */
const termSize = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(1000, Math.max(2, Math.round(v))) : fallback);

/** A note's label (#334's review): one line, no control characters, never reading as MOSS or the system, and
 *  always the plugin's own: it starts with the plugin's id. */
export function noteLabel(pluginId: string, raw: unknown): string {
  const clean = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) : "";
  const folded = foldTitle(clean);
  if (clean === "" || ["moss", "system", "waifucave"].some((w) => folded.includes(foldTitle(w)))) return pluginId;
  return clean.startsWith(`${pluginId}`) ? clean : `${pluginId}: ${clean}`;
}

/** A message's own id and who wrote it, as a plugin gives them to `conversation.send`. */
const MESSAGE_ID_MAX = 128, SENDER_MAX = 120;
/** One message id of one plugin as the delivery's (`DELIVERY_ID` in links/outbox.ts): two plugins' never meet, and it is never one of the engine's own. */
const messageDelivery = (pluginId: string, id: string): string => `plugin-${createHash("sha256").update(`${pluginId}\0${id}`).digest("hex").slice(0, 48)}`;

const opt = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The handlers for the six areas. */
export function areasApi(s: AreaServices): ApiHandlers {
  return areasParts(s).handlers;
}

/** The handlers, and `forget`, which closes and drops what a stopped or removed plugin had open (its terminals). */
export function areasParts(s: AreaServices): { handlers: ApiHandlers; forget(pluginId: string): Promise<void> } {
  const now = s.now ?? Date.now;
  const notRunning = (what: string): never => {
    if (s.starting?.() !== undefined) throw new ContractError("not_yet", `${what} isn't running on this environment yet`);
    // Its start is over without it: other words than an engine before `not_yet` had for both, which a page asks again (the SDK's NOT_OPEN_YET).
    throw new ContractError("refused", s.starting !== undefined ? `${what} didn't come up on this environment` : `${what} isn't running on this environment`);
  };
  const side = () => s.bots() ?? notRunning("the bot side");
  const node = () => s.node() ?? notRunning("the environment node");
  const links = () => s.links() ?? notRunning("the device links");
  const ledger = () => s.usage?.().ledger ?? notRunning("the usage ledger");
  const engine = () => side().routines ?? notRunning("the routine engine");
  const usageWatches = new Map<string, number>();
  /** The memory folder of `bot`, if the caller may read it: its own bot's always, any bot's with `memory.read`. */
  /** Whether `bot` is the plugin's own LIVE bot: its id is the plugin's top-level id and the bot side has it now. A
   *  folder or routine a removed bot left is no plugin's own (a plugin installed later under the same id doesn't
   *  inherit it): it needs the capability. */
  const ownLiveBot = (ctx: ApiCallContext, bot: string): boolean => topPluginIdOf(ctx.pluginId) === bot && (s.bots()?.bots.has(bot) ?? false);
  const memoryOf = (ctx: ApiCallContext, bot: string): string => {
    if (!ownLiveBot(ctx, bot) && !ctx.record.granted.includes("memory.read")) {
      throw new ContractError("refused", `${bot}'s memory needs the capability memory.read, which this plugin's OK doesn't list (a bot's own plugin reads its live bot's memory without it)`);
    }
    if (s.home === undefined) return notRunning("the bots' memory");
    const dir = botPaths(s.home, bot).memory;
    if (!(s.bots()?.bots.has(bot) ?? false) && !existsSync(dir)) throw new ContractError("not_found", `no bot ${bot}`);
    return dir;
  };

  // ---- conversation (D's session host) ----
  const sessionOf = (id: string) => {
    const v = side().host.get(id);
    if (!v) throw new ContractError("not_found", `no session ${id}`);
    return v;
  };
  const reachable = (id: string) => {
    const v = sessionOf(id);
    if (v.kind === "bot" && (v.bot === undefined || !side().bots.has(v.bot))) throw new ContractError("not_found", `the bot of ${id} isn't installed`);
    return v;
  };
  /** The plugins, for the rule of who has the calling one (`withoutPlugin`). */
  const pluginsFor = (ctx: ApiCallContext): Pick<PluginRegistry, "get"> => s.plugins ?? { get: (p) => (p === ctx.pluginId ? ctx.record : undefined) };
  /** What `sessions.names` says of a session; undefined for one it doesn't name: one that runs on another environment now (a bot's conversation goes with the
   *  environment that runs the bots), a private chat, a removed bot's, one without the plugin. */
  const named = (ctx: ApiCallContext, v: SessionView | undefined): SessionName | undefined => {
    if (v === undefined || v.private === true || !side().host.runsNowHere(v.id) || (v.kind === "bot" && (v.bot === undefined || !side().bots.has(v.bot)))) return undefined;
    const session = servedSession(side().host, v.id);
    if (session === undefined || withoutPlugin(pluginsFor(ctx), ctx.pluginId, session) !== undefined) return undefined;
    // (An agent that a bot started is somebody of its own, so it isn't said to be the bot.)
    const bot = v.kind === "bot" || v.kind === "side-thread" ? session.bot : undefined, called = v.title === undefined && v.kind === "bot" ? side().bots.get(v.bot!)?.name : undefined;
    const name = oneLine(v.title ?? (called === undefined ? undefined : plainText(called)), 200);
    const state = v.archived === true || v.status === "stopped" || v.status === "failed" ? "ended" : v.status === "idle" || v.status === "ready" ? "idle" : "working";
    return { id: v.id, kind: v.kind, ...(name === undefined ? {} : { name }), ...(bot === undefined ? {} : { bot }), state, usedAt: v.updatedAt };
  };
  // Judged for the plugin, never for the caller it carries (#334's review: a layer's call came as the user).
  const asPlugin = (ctx: ApiCallContext): Caller => ({ kind: "plugin", pluginId: ctx.pluginId });
  const sealedFor = (ctx: ApiCallContext) => !readsSealed(asPlugin(ctx));
  // Watches per plugin, across the areas.
  const watching = new Map<string, number>();
  const reserve = (ctx: ApiCallContext): (() => void) => {
    const n = watching.get(ctx.pluginId) ?? 0;
    if (n >= WATCHES_PER_PLUGIN) throw new ContractError("refused", `${ctx.pluginId} has ${WATCHES_PER_PLUGIN} watches open; close one first`);
    watching.set(ctx.pluginId, n + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (watching.get(ctx.pluginId) ?? 1) - 1;
      if (left <= 0) watching.delete(ctx.pluginId);
      else watching.set(ctx.pluginId, left);
    };
  };
  const watch = (ctx: ApiCallContext, open: () => Unsubscribe): Unsubscribe => {
    const release = reserve(ctx);
    let stop: Unsubscribe;
    try {
      stop = open();
    } catch (err) {
      release();
      throw err;
    }
    return () => {
      release();
      stop();
    };
  };
  const watchAsync = async (ctx: ApiCallContext, open: () => Promise<Unsubscribe>): Promise<Unsubscribe> => {
    const release = reserve(ctx);
    let stop: Unsubscribe;
    try {
      stop = await open();
    } catch (err) {
      release();
      throw err;
    }
    return () => {
      release();
      stop();
    };
  };

  // ---- computers and files (J's adapters, which take the arguments first) ----
  const route = (pick: (n: ComputerNode) => Record<string, ApiRoute>, path: string) =>
    (ctx: ApiCallContext, args: readonly unknown[]) => {
      const r = pick(node())[path];
      if (r === undefined) throw new ContractError("refused", `${path} is not served on this environment`);
      return r([...args], { pluginId: ctx.pluginId, caller: ctx.caller });
    };
  const ownCommand = () => ownEngineCommand(s.home);
  const computers = (n: ComputerNode) => computersApiRoutes(n.registry, n.holds, ownCommand);
  const files = (n: ComputerNode) => filesApiRoutes(n.tree, () => s.grants?.());

  // ---- terminals: each one its opener's ----
  const terminals = new Map<string, { pluginId: string; layer: boolean; stop?: Unsubscribe }>();
  const own = (ctx: ApiCallContext, id: string) => {
    const t = terminals.get(id);
    if (t === undefined || t.pluginId !== ctx.pluginId) throw new ContractError("not_found", `no terminal ${id} of ${ctx.pluginId}'s`);
    return t;
  };

  /** The sessions of one kind only (`dataKindOfSession`): a session of the other kind is `not_found`. */
  const readsOf = (kind: DataKind): Record<"list" | "get" | "watch" | "history" | "follow", ApiHandler> => {
    const listing = () => (kind === "sessions" ? s.restoredSessions?.() : undefined) ?? side().host;
    const sessionOfKind = (id: string) => {
      const v = sessionOf(id);
      if (dataKindOfSession(v) !== kind) throw new ContractError("not_found", `no session ${id}`);
      return v;
    };
    return {
    list: (_ctx, args) => {
      const f = opt(args[0]);
      const kinds = Array.isArray(f.kinds) ? (f.kinds as string[]) : undefined;
      return listing().list(typeof f.bot === "string" ? { bot: f.bot } : {}).filter((v) => dataKindOfSession(v) === kind && (kinds === undefined || kinds.includes(v.kind)));
    },
    get: (_ctx, args) => sessionOfKind(stringArg(args, 0, "the session")),
    watch: (ctx, args) => {
      const listener = listenerArg<SessionView>(args, 0);
      const host = side().host;
      return watch(ctx, () => host.watch((view) => { if (dataKindOfSession(view) === kind) listener(view); }));
    },
    history: async (ctx, args) => {
      const id = stringArg(args, 0, "the session");
      const page = opt(args[1]);
      const limit = typeof page.limit === "number" && page.limit >= 1 ? Math.min(Math.floor(page.limit), HISTORY_PAGE_MAX) : 50;
      const host = side().host;
      const v = sessionOfKind(id);
      if (page.opened === true && ctx.process === "ui") await s.whole?.(id);
      const stands = host.standing?.(id), opts = { kind: v.kind, sealed: sealedFor(ctx), pictures: true, ...(stands === undefined ? {} : { stands }) };
      // What this computer set aside and waits to be copied back is shown after the log's own (`conversationPage`).
      return conversationPage(host, id, { ...(typeof page.before === "number" ? { before: page.before } : {}), limit }, opts, HISTORY_SCAN_STEP);
    },
    // `since` (an integer, -1 for everything) replays after the watch opens, a page at a time with a yield between
    // pages, at most the latest REPLAY_MAX events; what lands meanwhile, records and transient events alike, waits for
    // the replay and then follows in the order it came (#333/#334's review: a transient never overtakes the replay).
    follow: (ctx, args) => {
      const id = stringArg(args, 0, "the session");
      const listener = listenerArg<WireEvent>(args, 1);
      const since = opt(args[2]).since;
      if (since !== undefined && !(Number.isInteger(since) && (since as number) >= -1)) throw new ContractError("invalid", "since is an event's seq, or -1 for every event");
      const host = side().host;
      const v = sessionOfKind(id);
      const stands = host.standing?.(id), opts = { kind: v.kind, sealed: sealedFor(ctx), pictures: true, ...(stands === undefined ? {} : { stands }) };
      const me = asPlugin(ctx);
      // The whole watch, its slot included, for a replay that fails (set once `watch` returns, before any page runs).
      let unsubscribe: Unsubscribe = () => {};
      const stopWatch = () => unsubscribe();
      unsubscribe = watch(ctx, () => {
        let closed = false;
        // The answer it is writing, for a view that opens in the middle of it: from its first word, before the next one comes (`reply_bubble`, as
        // `session.attach` tells a window). A bot's own conversation has its bubbles.
        const written = ctx.process === "ui" && v.kind !== "bot" ? host.writtenSoFar(id) : "";
        let replaying = typeof since === "number" || written !== "";
        let last = -Infinity;
        // What landed during the replay, in order: a record (sent once, by seq) or a transient event (sent as it is).
        const queued: { event: WireEvent; transient: boolean }[] = [];
        if (written !== "") queued.push({ event: { type: "reply_bubble", text: written, first: true, seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: now() } as WireEvent, transient: true });
        const send = (event: WireEvent) => {
          if (closed || event.seq <= last) return;
          last = event.seq;
          listener(event);
        };
        const offRecords = host.subscribe(id, (record) => {
          const event = projectRecord(record, opts);
          if (!event) return;
          if (replaying) queued.push({ event, transient: false });
          else send(event);
        });
        // What's set up after the first subscription comes off again if any of it throws (#367's review).
        let offTransient: Unsubscribe | undefined;
        try {
          offTransient = host.onTransient(id, (event) => {
            if (closed || !transientFor(me, event.type)) return;
            const e = { ...event, seq: Math.max(0, host.length(id) - 1), sessionId: id, ts: now() } as WireEvent;
            if (replaying) queued.push({ event: e, transient: true });
            else listener(e);
          });
          if (replaying) {
            const end = host.length(id) - 1;
            let after = typeof since === "number" ? Math.max(since, end - REPLAY_MAX) : end;
            const page = () => {
              if (closed) return;
              if (after < end) {
                // A read that throws ends the follow, rather than leaving it replaying with its queue growing (#358's
                // review).
                let events: WireEvent[];
                try {
                  events = projectRecords(host.history(id, { afterSeq: after, limit: Math.min(REPLAY_PAGE, end - after) }), opts);
                } catch {
                  // The plugin hears that its follow ended (`follow_ended`, the last event's seq), then nothing more.
                  const ended = { type: "follow_ended", sessionId: id, seq: last === -Infinity ? -1 : last, ts: now(), reason: "the session's history couldn't be read" } as WireEvent;
                  stopWatch();
                  try {
                    listener(ended);
                  } catch {
                    // the plugin's listener; its error is its own
                  }
                  return;
                }
                for (const event of events) send(event);
                after += REPLAY_PAGE;
                setImmediate(page);
                return;
              }
              replaying = false;
              for (const q of queued.splice(0)) {
                if (closed) break;
                if (q.transient) listener(q.event);
                else send(q.event);
              }
            };
            setImmediate(page);
          }
        } catch (err) {
          closed = true;
          offRecords();
          offTransient?.();
          throw err;
        }
        return () => {
          closed = true;
          offRecords();
          offTransient?.();
        };
      });
      return unsubscribe;
    },
    };
  };

  const handlers: ApiHandlers = {
    ...reports({ now, ledger, sessionOf, notices: s.notices }),
    "net.page": async (ctx, args) => {
      const url = stringArg(args, 0, "a public page's address", 4096);
      const bot = args[1] === undefined ? undefined : s.pageOwner?.(ctx.pluginId, stringArg(args, 1, "the page watch"), url);
      if (args[1] !== undefined && !bot) throw new ContractError("refused", "This browser watch is no longer active.");
      if (!s.browser?.()) await s.starting?.();
      const pages = s.browser?.()?.publicPages;
      if (!pages || s.pageAvailable?.() === false) return "unavailable";
      const record = { kind: "network", tool: "net.page", via: "browser.page", plugin: ctx.pluginId, host: URL.canParse(url) ? new URL(url).hostname : "" };
      try {
        const page = await pages.read(ctx.pluginId, url, s.dangerousAdded ?? (() => []), bot);
        if (typeof page !== "string") s.audit?.({ ...record, outcome: "ok", status: page.status });
        return page;
      } catch (err) {
        s.audit?.({ ...record, outcome: "failed" });
        if (isContractError(err)) throw err;
        throw new ContractError("failed", "the built-in browser couldn't read the page");
      }
    },
    // The reads of a conversation, by kind (§3.6): `conversation.*` serves bots' conversations (`conversation.read`) and
    // `sessions.*` code sessions (`sessions.read`), each the same code over the sessions of its kind; a session of the
    // other kind answers `not_found`, as a session that isn't there does.
    ...Object.fromEntries(Object.entries(readsOf("bots")).map(([k, v]) => [`conversation.${k}`, v])),
    ...Object.fromEntries(Object.entries(readsOf("sessions")).map(([k, v]) => [`sessions.${k}`, v])),
    "sessions.names": (ctx) => side().host.list().flatMap((v) => named(ctx, v) ?? []),
    // Begun and ended as the plugin sees them: a session it is turned off for, or that its scope now leaves out, is over for it, and so is a bot's
    // conversation once another environment runs the bots, where it begins.
    "sessions.watchNames": (ctx, args) => {
      const listener = listenerArg<SessionNews>(args, 0);
      const { host, bots, gate } = side(), open = new Map<string, SessionName>();
      const look = (id: string, tell = true): void => {
        const now = named(ctx, host.get(id)), was = open.get(id);
        if (now !== undefined && now.state !== "ended") {
          open.set(id, now);
          if (was === undefined && tell) listener({ event: "began", session: now });
        } else if (open.delete(id) && tell) listener({ event: "ended", session: { ...(now ?? was!), state: "ended" } });
      };
      const all = (tell = true): void => { for (const id of new Set([...open.keys(), ...host.list().map((v) => v.id)])) look(id, tell); };
      return watch(ctx, () => {
        all(false);
        const offs = [host.watch((v) => look(v.id)), bots.onEvent((e) => { if (e.type === "bot_changed" || e.type === "bot_removed" || e.type === "bot_deleted") all(); }), gate.watch(() => all()), s.plugins?.watch((c) => { if (c.type === "plugin") all(); })];
        return () => { for (const off of offs) off?.(); };
      });
    },
    "conversation.note": async (ctx, args) => {
      const id = stringArg(args, 0, "the session");
      const n = opt(args[1]);
      if (typeof n.text !== "string" || n.text.trim() === "") throw new ContractError("invalid", "a note needs text");
      if (n.text.length > MESSAGE_MAX) throw new ContractError("invalid", `a note is at most ${MESSAGE_MAX} characters`);
      reachable(id);
      refuseWithoutPlugin(pluginsFor(ctx), ctx.pluginId, servedSession(side().host, id), id);
      const label = noteLabel(ctx.pluginId, n.label);
      await side().host.deliver(id, { from: "note", label, text: n.text, by: { kind: "plugin", pluginId: ctx.pluginId } });
    },
    "conversation.send": async (ctx, args) => {
      const id = stringArg(args, 0, "the session");
      const text = args[1];
      if (typeof text !== "string" || text.trim() === "") throw new ContractError("invalid", "a message needs text");
      if (text.length > MESSAGE_MAX) throw new ContractError("invalid", `a message is at most ${MESSAGE_MAX} characters`);
      // (A bot by its own id is its conversation, which only the engine knows the session of.)
      const target = side().bots.has(id) ? side().bots.mainSession(id) : id;
      const view = reachable(target);
      // (An environment takes no plugin's message from another one: links/bot-relay.ts.)
      if (side().host.runsElsewhere?.(target) === true) throw new ContractError("refused", `${id} lives on ${view.computer}: a plugin's message reaches only the bots and sessions of its own environment`);
      // The person's switch and the plugin's own scope hold for what comes in too.
      refuseWithoutPlugin(pluginsFor(ctx), ctx.pluginId, servedSession(side().host, target), id);
      const about = opt(args[2]);
      if (about.sender !== undefined && typeof about.sender !== "string") throw new ContractError("invalid", "a message's `sender` is a line of text");
      if (about.id !== undefined && (typeof about.id !== "string" || about.id === "" || about.id.length > MESSAGE_ID_MAX)) throw new ContractError("invalid", `a message's \`id\` is 1 to ${MESSAGE_ID_MAX} characters`);
      const sender = oneLine(about.sender as string | undefined, SENDER_MAX);
      await side().host.deliver(target, {
        from: "plugin", pluginId: ctx.pluginId, text, ...(sender === undefined ? {} : { sender }),
        ...(about.id === undefined ? {} : { deliveryId: messageDelivery(ctx.pluginId, about.id as string) }),
      });
    },

    // A plugin's own trigger fired (§7): the engine checks the plugin adds that trigger type and the routine uses it,
    // and runs it here; the payload reaches the run marked as the trigger's.
    "routines.fire": async (ctx, args) => {
      const routine = stringArg(args, 0, "the routine");
      const type = stringArg(args, 1, "the trigger type", 64);
      const payload = args[2];
      if (payload !== undefined && (typeof payload !== "string" || payload.length > ROUTINE_FIRE_PAYLOAD_MAX)) throw new ContractError("invalid", `a trigger's payload is a string of at most ${ROUTINE_FIRE_PAYLOAD_MAX} characters`);
      const came = args[3] === undefined || args[3] === null ? undefined : cameFrom(args[3]);
      if (args[3] !== undefined && args[3] !== null && came === undefined) throw new ContractError("invalid", "what came is a number of messages, and where they stand");
      const engine = side().routines ?? notRunning("the routines");
      const named = ctx.record.name as string | { en?: string } | undefined;
      const name = typeof named === "string" ? named : named?.en;
      await engine.fire(routine, type, { pluginId: ctx.pluginId, ...(name ? { name } : {}) }, payload, { detach: true, ...(came === undefined ? {} : { came }) });
      return null;
    },
    "bots.list": () => side().bots.list(),
    "bots.get": (_ctx, args) => {
      const id = stringArg(args, 0, "the bot");
      const bot = side().bots.get(id);
      if (!bot) throw new ContractError("not_found", `no bot ${id}`);
      return bot;
    },
    "bots.watch": (ctx, args) => {
      const listener = listenerArg<BotView>(args, 0);
      const bots = side().bots;
      return watch(ctx, () => bots.onEvent((e) => {
        if (e.type === "bot_changed") listener(e.bot);
      }));
    },

    "computers.list": route(computers, "computers.list"),
    "computers.get": route(computers, "computers.get"),
    "computers.holds": route(computers, "computers.holds"),
    "computers.takeHold": route(computers, "computers.takeHold"),
    "computers.releaseHold": route(computers, "computers.releaseHold"),
    "computers.setUserWorking": route(computers, "computers.setUserWorking"),
    "computers.setActionRunning": route(computers, "computers.setActionRunning"),
    "computers.mossWindows": route(computers, "computers.mossWindows"),
    "computers.watch": (ctx, args) => {
      const listener = listenerArg<unknown>(args, 0);
      const registry = node().registry;
      return watch(ctx, () => registry.watch((c) => {
        if (c.type === "computer") listener(withOwnCommand(c.computer, registry.self().name, ownCommand));
      }));
    },

    "devices.list": () => {
      const l = links();
      const main = l.main === undefined ? null : mainForList(l.main);
      const self = l.registry.self().id;
      const own = l.programKeys?.registrations(self);
      return l.registry.list().map((d) => deviceView(d, self, l.transport.links().find((k) => k.peer === d.id), d.id === main, own));
    },
    "devices.revoked": () => links().registry.all().flatMap((d) => (d.revokedAt === undefined ? [] : [{ id: d.id, revokedAt: d.revokedAt }])),
    "devices.watch": (ctx, args) => {
      const listener = listenerArg<DeviceView>(args, 0);
      const l = links();
      return watch(ctx, () => {
      const self = l.registry.self().id;
      const view = (id: string) => {
        const d = l.registry.get(id);
        if (d === undefined || d.revokedAt !== undefined) return;
        listener(deviceView(d, self, l.transport.links().find((k) => k.peer === id), id === (l.main === undefined ? null : mainForList(l.main)), l.programKeys?.registrations(self)));
      };
      const offRegistry = l.registry.watch((c) => {
        if (c.type !== "revoked") view(c.device.id);
      });
      const offLinks = l.transport.watch((link) => view(link.peer));
      return () => {
        offRegistry();
        offLinks();
      };
      });
    },

    // ---- memory (lane D's memory folder, read-only) ----
    // A bot plugin's own bot (the bot whose id is the plugin's top-level id) with no capability: its own data. Any other
    // bot with `memory.read`, whose OK line says "reads your bots' memories" (the coordinator's ruling: the card decides).
    "memory.list": (ctx, args) => {
      const dir = memoryOf(ctx, stringArg(args, 0, "the bot", 64));
      return listMemory(dir);
    },
    "memory.read": (ctx, args) => {
      const dir = memoryOf(ctx, stringArg(args, 0, "the bot", 64));
      return readMemory(dir, stringArg(args, 1, "the memory file's path", 4096));
    },

    // ---- routines (lane D's routine engine, read-only) ----
    // A bot plugin's own bot's routines with no capability; every bot's with `routines.read`, whose OK line says "sees
    // your routines and their runs" (the same rule as memory's).
    "routines.list": (ctx, args) => {
      const f = opt(args[0]);
      if (f.bot !== undefined && typeof f.bot !== "string") throw new ContractError("invalid", "the filter is { bot? }");
      const own = topPluginIdOf(ctx.pluginId);
      const granted = ctx.record.granted.includes("routines.read");
      if (granted) return engine().list(f.bot as string | undefined);
      if (f.bot !== undefined && (f.bot !== own || !ownLiveBot(ctx, own))) throw new ContractError("refused", `${String(f.bot)}'s routines need the capability routines.read, which this plugin's OK doesn't list (a bot's own plugin sees its live bot's without it)`);
      return ownLiveBot(ctx, own) ? engine().list(own).filter((r) => r.state !== "bot-removed") : [];
    },
    "routines.runs": (ctx, args) => {
      const id = stringArg(args, 0, "the routine", 128);
      const page = opt(args[1]);
      const r = engine().get(id);
      if (r === undefined) throw new ContractError("not_found", `no routine ${id}`);
      if ((!ownLiveBot(ctx, r.bot) || r.state === "bot-removed") && !ctx.record.granted.includes("routines.read")) {
        throw new ContractError("refused", `${r.bot}'s routines need the capability routines.read, which this plugin's OK doesn't list (a bot's own plugin sees its live bot's without it)`);
      }
      const before = typeof page.cursor === "string" ? Number.parseInt(page.cursor, 10) : undefined;
      const limit = typeof page.limit === "number" && Number.isFinite(page.limit) ? Math.min(ROUTINE_RUNS_MAX, Math.max(1, Math.floor(page.limit))) : undefined;
      const got = engine().runs(id, { ...(before === undefined || Number.isNaN(before) ? {} : { before }), ...(limit === undefined ? {} : { limit }) });
      return { runs: got.runs, ...(got.next === undefined ? {} : { next: String(got.next) }) };
    },

    // ---- usage (lane D's ledger, read-only; `usage.read`) ----
    "usage.rows": (_ctx, args) => {
      const q = USAGE_METHODS.usageRows.params.safeParse(args[0] ?? {});
      if (!q.success) throw new ContractError("invalid", "usage.rows takes { since, until?, environment?, source?, bot?, session?, cursor?, limit? }");
      const d = q.data;
      if (d.limit !== undefined && d.limit > USAGE_ROWS_MAX) throw new ContractError("invalid", `usage.rows takes a limit of at most ${USAGE_ROWS_MAX}`);
      return ledger().rows({
        since: d.since, ...(d.until === undefined ? {} : { until: d.until }), ...(d.computer === undefined ? {} : { computer: d.computer }),
        ...(d.source === undefined ? {} : { source: d.source }), ...(d.bot === undefined ? {} : { bot: d.bot }), ...(d.session === undefined ? {} : { session: d.session }),
        ...(d.cursor === undefined ? {} : { cursor: d.cursor }), ...(d.limit === undefined ? {} : { limit: d.limit }),
      });
    },
    "usage.summary": (_ctx, args) => {
      const q = USAGE_METHODS.usageSummary.params.safeParse(args[0] ?? {});
      if (!q.success) throw new ContractError("invalid", "usage.summary takes { from, to, groupBy, bot?, session?, timeZone? }");
      const d = q.data;
      return ledger().summary({ from: d.from, to: d.to, groupBy: d.groupBy, ...(d.bot === undefined ? {} : { bot: d.bot }), ...(d.session === undefined ? {} : { session: d.session }), ...(d.timeZone === undefined ? {} : { timeZone: d.timeZone }) });
    },
    "usage.plans": async () => {
      const plans = s.usage?.().plans;
      if (plans === undefined) return notRunning("the usage service");
      return plans();
    },
    "usage.watch": (ctx, args) => {
      const listener = listenerArg<number>(args, 0);
      const l = ledger();
      const n = usageWatches.get(ctx.pluginId) ?? 0;
      if (n >= USAGE_WATCHES_PER_PLUGIN) throw new ContractError("refused", `${ctx.pluginId} has ${USAGE_WATCHES_PER_PLUGIN} usage watches open; close one first`);
      const stop = watch(ctx, () => l.watch((since) => listener(since)));
      usageWatches.set(ctx.pluginId, n + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const left = (usageWatches.get(ctx.pluginId) ?? 1) - 1;
        if (left <= 0) usageWatches.delete(ctx.pluginId);
        else usageWatches.set(ctx.pluginId, left);
        stop();
      };
    },

    "files.stat": route(files, "files.stat"),
    "files.readText": route(files, "files.readText"),
    "files.readBytes": route(files, "files.readBytes"),
    "files.write": route(files, "files.write"),
    "files.writeBegin": route(files, "files.writeBegin"),
    "files.writePiece": route(files, "files.writePiece"),
    "files.writeEnd": route(files, "files.writeEnd"),
    "files.list": route(files, "files.list"),
    "files.path": route(files, "files.path"),
    "files.folderSave": route(files, "files.folderSave"),
    "files.remove": route(files, "files.remove"),
    "files.move": route(files, "files.move"),
    "files.glob": route(files, "files.glob"),
    // J's adapter, with `ignoreCase` passed on (the SDK's option; the tree takes it).
    "files.grep": (ctx, args) => {
      const p = opt(args[1]);
      return node().tree.grepAll(stringArg(args, 0, "the pattern", 4096), {
        as: { kind: "plugin", pluginId: ctx.pluginId }, cwd: stringArg([p.cwd], 0, "cwd", 4096),
        ...(typeof p.glob === "string" ? { glob: p.glob } : {}),
        limit: typeof p.limit === "number" && Number.isFinite(p.limit) ? Math.min(GREP_LIMIT_MAX, Math.max(1, Math.floor(p.limit))) : GREP_LIMIT_MAX,
        ...(p.ignoreCase === true ? { ignoreCase: true } : {}),
      } as Parameters<ComputerNode["tree"]["grepAll"]>[1]);
    },
    "files.watch": (ctx, args) => {
      const tree = node().tree;
      const path = stringArg(args, 0, "the path", 4096);
      if (path.startsWith("grant:")) throw new ContractError("refused", "a picked file isn't watched");
      const listener = listenerArg(args, 1);
      return watchAsync(ctx, () => filesWatch(tree, ctx, path, listener));
    },

    "terminal.open": async (ctx, args) => {
      const p = opt(args[0]);
      const computer = stringArg([p.computer], 0, "the environment");
      const cols = termSize(p.cols, 80);
      const rows = termSize(p.rows, 24);
      const n = node();
      const layer = ctx.process === "ui";
      const entry: { pluginId: string; layer: boolean; stop?: Unsubscribe } = { pluginId: ctx.pluginId, layer };
      // A layer's output reaches the app as `terminal_output`; every terminal, a host half's too, is dropped from the
      // map when its shell exits (#333/#334's review). The listener is on before the open, so a shell that exits before
      // the open returns isn't missed (#358's review): until the id is known, output is held (a bounded few), then
      // ours is replayed and the rest let go.
      const emit = layer ? s.emitToApp : undefined;
      let terminalId: string | undefined;
      let early: TerminalOutput[] | undefined = [];
      let earlyBytes = 0;
      const handle = (o: TerminalOutput) => {
        emit?.({ type: "terminal_output", pluginId: ctx.pluginId, terminalId: o.terminalId, data: o.data, ...(o.exited !== undefined ? { exited: o.exited } : {}), ...(o.pipes ? { pipes: true } : {}) });
        if (o.exited !== undefined) {
          entry.stop?.();
          terminals.delete(o.terminalId);
        }
      };
      entry.stop = n.terminals.onOutput((o) => {
        if (terminalId === undefined) {
          // Output is held up to a byte budget (#367's review: a chunk can be a megabyte, and this sees every terminal
          // on the node); past it, output is dropped and an exit is kept without its data (one per shell). So when
          // other terminals flood the window, this terminal's own first output can be lost; its exit never is.
          if (early === undefined) return;
          if (earlyBytes + o.data.length <= EARLY_OUTPUT_BYTES) {
            earlyBytes += o.data.length;
            early.push(o);
          } else if (o.exited !== undefined) early.push({ terminalId: o.terminalId, data: "", exited: o.exited });
          return;
        }
        if (o.terminalId === terminalId) handle(o);
      });
      try {
        // Opened as the call's caller, the plugin (a layer's call is its plugin's too, never the user's), which a
        // computer at read-only refuses (J's rule).
        ({ terminalId } = await n.terminals.open({
          computer, cols, rows,
          ...(typeof p.cwd === "string" ? { cwd: p.cwd } : {}),
          ...(ctx.session !== undefined ? { session: ctx.session } : typeof p.session === "string" ? { session: p.session } : {}),
        }, ctx.caller));
      } catch (err) {
        entry.stop();
        throw err;
      }
      terminals.set(terminalId, entry);
      const held = early.filter((o) => o.terminalId === terminalId);
      early = undefined;
      for (const o of held) handle(o);
      return { terminalId };
    },
    // A tab an agent opened is joined on the bundled panel's own connection (`terminal.join`), whose keys the app's main process hands over.
    "terminal.join": async () => {
      throw new ContractError("refused", "only MOSS Code's own terminal panel shows a tab an agent opened");
    },
    // F5: no plugin call writes to a terminal. What reaches one is only the user's own key press or paste, which the app's
    // main process saw come to the frame and hands over itself (`terminal.write` on the plugin's connection, a call the
    // general door never passes: layer-links.ts `MAIN_ONLY`). This member is the component SDK's name for that path; a
    // call that reaches the core here, with bytes of the plugin's own choosing, is refused.
    "terminal.input": async () => {
      // Refused whichever terminal it names, its own included (one opened over `terminal.open` on its connection too).
      throw new ContractError("refused", "a terminal takes only the user's own key presses and pastes, which the app hands over itself; a plugin's call writes nothing to it");
    },
    "terminal.onData": (ctx, args) => {
      const id = stringArg(args, 0, "the terminal");
      own(ctx, id);
      const listener = listenerArg<string>(args, 1) as unknown as (data: string, exited?: { code: number | null }, pipes?: boolean) => void;
      const terms = node().terminals;
      return watch(ctx, () => terms.onOutput((o) => {
        if (o.terminalId !== id) return;
        if (o.pipes) listener(o.data, o.exited, true);
        else listener(o.data, o.exited);
      }));
    },
    "terminal.resize": async (ctx, args) => {
      const id = stringArg(args, 0, "the terminal");
      own(ctx, id);
      if (typeof args[1] !== "number" || typeof args[2] !== "number") throw new ContractError("invalid", "a terminal's size is cols and rows");
      await node().terminals.resize(id, termSize(args[1], 80), termSize(args[2], 24));
    },
    "terminal.close": async (ctx, args) => {
      const id = stringArg(args, 0, "the terminal");
      const t = own(ctx, id);
      t.stop?.();
      terminals.delete(id);
      await node().terminals.close(id);
    },
  };
  return {
    // The Browser tool's `browser.*` (bundled `moss` tree, `browser` capability): the browser read at each call.
    handlers: { ...handlers, ...browserApiHandlers(() => s.browser?.(), s.browserDrives, () => notRunning("the MOSS Browser")) },
    async forget(pluginId) {
      for (const [id, t] of [...terminals]) {
        if (t.pluginId !== pluginId) continue;
        t.stop?.();
        terminals.delete(id);
        await s.node()?.terminals.close(id).catch(() => {});
      }
    },
  };
}
