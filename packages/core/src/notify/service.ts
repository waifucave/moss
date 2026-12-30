// A plugin's notifications (`notify.send`, spec §10; the controller's ruling of 2026-11-11), and the desktop door the
// bundled notifier shows them through (`desktop.show`, `desktop.close`). One service on this computer:
//
// * **`notify.send`** (the plugin API, from its host half or its UI layer alike: one handler) needs the `notify`
//   capability, which the router checks against what the user OK'd and the OK card names. In order:
//   1. a plugin the user muted (Settings; `notify.setMuted`, the user's own choice in `<home>/settings/
//      notifications.json`, which no plugin reaches) is refused, and no notifier sees it;
//   2. while an approval card waits on this computer, it is refused: a plugin's banner never sits over a sealed card
//      (and one already up is closed when a card arrives, below);
//   3. at most `NOTIFY_PER_MINUTE` a minute and `NOTIFY_PER_HOUR` an hour per plugin, its host half and its layer
//      counted together; one past that is refused, with when to try again;
//   4. then every active `notifiers` entry is handed a `notification` update: the title and body (cut to 120 and 400
//      characters, on one line), and the sender as the registry knows it (its id, its manifest's name, whether it is
//      the bundled `moss` tree's), never as the plugin said. The plugin's `session` isn't taken: no plugin names
//      where a click goes.
// * **The notifiers** are called one update at a time each; while one's `notify` runs, a newer update replaces the
//   waiting one about the same thing (the same bot or session and kind, the same plugin; `NotifierUpdate.seq`), so a
//   notifier may see gaps and always ends on the latest of each, and one bot's card is never lost to another's message.
//   A `clear` takes its turn with them, and says whom the user caught up with.
// * **The desktop door** (`PluginApi.desktop`, the bundled `moss` tree's process only: the router refuses it to any
//   other plugin) sends `app.notify` and `app.notify.close` to this computer's app. Its banners have no buttons: a
//   click only brings the app forward. A banner shown for a plugin's notification is closed when a card arrives, and
//   none is shown while one waits. Ids are kept apart per notifier plugin.
//
// * **The core's own updates** (`core`, fed by `core-updates.ts`): a bot's message (a turn it ended that the user didn't
//   start), a card or a question that now waits, an agent that finished, go to the same notifiers as `kind` updates from
//   sender `moss`, with the bot and session and no words. No mute, rate or waiting-card rule applies to them (a card's
//   own notice above all); `unseen` is how many of them this bot has put up since the user last answered in it.
//
// What it doesn't do yet (named in the capability matrix): a routine's result (`routine-result`) doesn't reach the
// notifiers, and a `runsOn: "each"` notifier is called on this computer only.
import { serviceChoice } from "../plugin-host/offers";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NOTIFY_PER_HOUR, NOTIFY_PER_MINUTE, type NotifierUpdate } from "@waifucave/moss-plugin-sdk";
import { APP_METHODS, phonesToWake, topPluginIdOf, type PairedPhone, type SessionKind } from "@waifucave/moss-protocol";
import { handler, type MethodHandler } from "../rpc/handler";
import type { ApprovalBroker } from "../contracts/approval-broker";
import type { Clock } from "../contracts/clock";
import { ContractError, type Unsubscribe } from "../contracts/common";
import type { ApiHandlers } from "../plugin-host/api/router";
import type { ApiRouter, PluginHost } from "../contracts/plugin-host";
import type { PluginRegistry } from "../contracts/plugin-registry";

/** Quotation marks of every script (straight and curly, guillemets, CJK corner brackets, fullwidth). */
export const NAME_QUOTES = /[\p{Pi}\p{Pf}"'`\u00ab\u00bb\u2018-\u201f\u2039\u203a\u2e42\u300c-\u300f\u301d-\u301f\ufe41-\ufe44\uff02\uff07\uff62\uff63]/gu;

/** What a notification's words may hold once cut: one line each. */
export const NOTIFY_TITLE_MAX = 120;
export const NOTIFY_BODY_MAX = 400;

/** This computer's app, as the door reaches it: fire-and-forget, `false` when no app is connected here. */
export interface DesktopPort {
  /** `about`: the sessions that wait for the person, for one that says so; `news`: those it says something new of (`left-notices.ts`). */
  notify(params: { id: string; title: string; body?: string; session?: string; urgent?: boolean; silent?: boolean }, about?: readonly string[], news?: readonly string[]): boolean;
  close(id?: string): void;
}

export interface NotifyServiceOptions {
  home: string;
  computer: string;
  clock: Pick<Clock, "now">;
  registry: Pick<PluginRegistry, "get" | "entries" | "chosen">;
  /** The plugin host the notifiers run on, read at each dispatch (it starts after this service, which it serves). */
  host: () => Pick<PluginHost, "invoke"> | undefined;
  approvals?: Pick<ApprovalBroker, "pending" | "watch">;
  /** The paired phones and the app each paired as, read at each of the core's own updates (the device registry's phones,
   *  revoked ones included: `phonesToWake` leaves them out). Without it an update names no phones, and a notifier that
   *  wakes phones wakes them all. */
  phones?: () => readonly PairedPhone[];
  /** What a plugin may use now (the registry's grants in force: `pluginCapabilities`). A notifier is handed
   *  `NotifierUpdate.phones` only when this holds `devices.read` for it; without this option none is. */
  grants?: (pluginId: string) => readonly string[] | undefined;
  desktop?: DesktopPort;
  /** Whether the window in front shows this bot's conversation, or this session: a banner about it isn't shown. */
  inSight?: (about: { bot?: string; session?: string }) => boolean;
  log?: (line: string) => void;
}

export function notifyMutesFile(home: string): string {
  return join(home, "settings", "notifications.json");
}

/** The plugins no mute reaches: the bundled `moss` tree and its children, MOSS's own (the controller's ruling; lane
 *  B's door refuses the same). A bundled bot (`alpha`) is muted like any plugin: its `notify.send` notices are a bot's. */
export const UNMUTABLE_TOP_IDS: readonly string[] = ["moss"];
export const unmutable = (pluginId: string): boolean => UNMUTABLE_TOP_IDS.includes(topPluginIdOf(pluginId));

export function readNotifyMutes(home: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(notifyMutesFile(home), "utf8")) as { muted?: unknown };
    return Array.isArray(raw.muted) ? raw.muted.filter((x): x is string => typeof x === "string" && !unmutable(x)).slice(0, 1024) : [];
  } catch {
    return [];
  }
}

/** Mutes or unmutes a plugin (`notify.setMuted`, the user's own call). */
export function writeNotifyMute(home: string, pluginId: string, muted: boolean): void {
  const now = new Set(readNotifyMutes(home));
  if (muted) now.add(pluginId);
  else now.delete(pluginId);
  const file = notifyMutesFile(home);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(tmp, `${JSON.stringify({ muted: [...now].sort() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

/** `notify.mutes` and `notify.setMuted`: the user's alone (the app, the CLI), never a plugin's or a bot's. */
export function notifyMuteMethods(o: { home: string; changed?: () => void }): Record<string, MethodHandler> {
  const M = APP_METHODS;
  const userOnly = (ctx: { caller: { kind: string } }) => {
    if (ctx.caller.kind !== "user") throw new ContractError("refused", "only you choose which plugins may notify you");
  };
  return {
    [M.notifyMutes.name]: handler(M.notifyMutes, (_p, ctx) => (userOnly(ctx), { muted: readNotifyMutes(o.home) })),
    [M.notifySetMuted.name]: handler(M.notifySetMuted, ({ pluginId, muted }, ctx) => {
      userOnly(ctx);
      if (unmutable(pluginId)) throw new ContractError("refused", `${pluginId} is part of MOSS itself, whose notices can't be muted`);
      writeNotifyMute(o.home, pluginId, muted);
      o.changed?.();
      return { ok: true as const };
    }),
  };
}

/** `notify.send` from a plugin's UI layer, on its own connection: the plugin is the connection's (its token's), and the
 *  call goes through the plugin API's router as its host half's does (the `notify` capability, the same rules, the
 *  same rate). */
export function notifyLayerMethods(router: ApiRouter): Record<string, MethodHandler> {
  const M = APP_METHODS;
  return {
    [M.notifySend.name]: handler(M.notifySend, async (p, ctx) => {
      if (ctx.caller.kind !== "plugin") throw new ContractError("refused", "only a plugin sends a notification this way");
      const pluginId = ctx.caller.pluginId;
      await router({ pluginId, process: "ui", path: "notify.send", args: [p], caller: { kind: "plugin", pluginId } });
      return { ok: true as const };
    }),
  };
}

/** `newer` with the phones of both it and `older` (absent is every phone, which includes the rest): what a notifier that
 *  was busy while two updates came in needs, so neither one's phones lose their push. */
export function mergePhones(newer: NotifierUpdate, older: NotifierUpdate): NotifierUpdate {
  if (newer.phones === undefined) return newer;
  if (older.phones === undefined) {
    const { phones: _all, ...everyone } = newer;
    return everyone;
  }
  return { ...newer, phones: [...new Set([...older.phones, ...newer.phones])] };
}

/** The capability that lets a notifier see which phones an update is for: the ids are the user's devices, which `devices.read`
 *  is the grant for everywhere else. */
export const PHONES_CAPABILITY = "devices.read";

/** `update` as the notifier `pluginId` may see it: without the phone ids unless it holds `devices.read`. A general gate, no
 *  plugin's id in it; an update that names no phones is the same object. */
export function forNotifier(update: NotifierUpdate, grants: readonly string[] | undefined): NotifierUpdate {
  if (update.phones === undefined || grants?.includes(PHONES_CAPABILITY) === true) return update;
  const { phones: _phones, ...withoutPhones } = update;
  return withoutPhones;
}

/** One line, no control or direction marks, bounded to `max`. */
export function notifyLine(text: string, max: number): string {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁦-⁩﻿]/g, " ").replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** Whom the user caught up with (`NotifierHandler.clear`). */
type CaughtUp = { bot: string } | { session: string };

/** What an update is about: a newer one about the same takes a waiting one's place. */
const aboutOf = (u: NotifierUpdate): string => JSON.stringify(u.kind === "notification" ? [u.kind, u.sender.pluginId] : [u.kind, u.bot ?? "", u.bot === undefined ? u.session ?? "" : ""]);

interface Lane {
  running: boolean;
  /** The newest update of each thing (`aboutOf`), oldest first. */
  waiting: Map<string, NotifierUpdate>;
  /** The `clear` calls to make before them, by whom they are about. */
  clears: Map<string, CaughtUp>;
  /** Updates another desktop notifier failed to show: each is tried here once, after the ones waiting. */
  handoffs?: NotifierUpdate[];
  /** The user caught up with what the running call is about. */
  answered?: boolean;
  desktop?: boolean;
  /** The update its current `notify` call is for. */
  current?: NotifierUpdate;
}

export class NotifyService {
  readonly #o: NotifyServiceOptions;
  #seq = 0;
  /** Each plugin's sends in the last hour (shared time), oldest first. */
  readonly #sent = new Map<string, number[]>();
  /** Each notifier plugin's queue. */
  readonly #lanes = new Map<string, Lane>();
  /** Each bot's core updates since the user last answered in it. */
  readonly #unseen = new Map<string, { count: number; who: CaughtUp }>();
  /** Door ids shown for a plugin's notification, closed when a card arrives. */
  readonly #pluginBanners = new Set<string>();
  /** Every door id shown, by the notifier plugin that showed it. */
  readonly #shownBy = new Map<string, Set<string>>();
  readonly #unwatch: Unsubscribe | undefined;

  constructor(o: NotifyServiceOptions) {
    this.#o = o;
    this.#unwatch = o.approvals?.watch((e) => {
      // Any card the app shows: it may sit on any computer's card list, and the banner is this computer's.
      if (e.type !== "requested") return;
      for (const id of this.#pluginBanners) o.desktop?.close(id);
      this.#pluginBanners.clear();
    });
  }

  close(): void {
    this.#unwatch?.();
  }

  muted(): string[] {
    return readNotifyMutes(this.#o.home);
  }

  #cardWaiting(): boolean {
    return (this.#o.approvals?.pending().length ?? 0) > 0;
  }

  /** `notify.send` for `pluginId` (the router's: the plugin is the call's, never a parameter). */
  send(pluginId: string, raw: unknown): { ok: true } {
    const n = (raw ?? {}) as { title?: unknown; body?: unknown };
    if (typeof n.title !== "string" || n.title.trim() === "") throw new ContractError("invalid", "notify.send needs a title");
    if (n.body !== undefined && typeof n.body !== "string") throw new ContractError("invalid", "a notification's body is text");
    const top = topPluginIdOf(pluginId);
    // A plugin's mute is a plugin's alone: MOSS's own notices (an approval card's above all) are never subject to one,
    // and the bundled `moss` tree can't be muted (`unmutable`). Whoever routes the core's own updates
    // through the notifiers keeps them out of this check.
    const mutes = this.muted();
    if (mutes.includes(pluginId) || mutes.includes(top)) throw new ContractError("refused", `${pluginId}'s notifications are muted in Settings`);
    if (this.#cardWaiting()) throw new ContractError("refused", "an approval card is waiting on this environment; a plugin's notification can't show over it, try again once it is answered");
    const now = this.#o.clock.now();
    const sent = (this.#sent.get(top) ?? []).filter((t) => now - t < 3_600_000);
    const lastMinute = sent.filter((t) => now - t < 60_000);
    if (lastMinute.length >= NOTIFY_PER_MINUTE) {
      const wait = Math.ceil((60_000 - (now - lastMinute[0]!)) / 1000);
      throw new ContractError("refused", `${pluginId} sent ${NOTIFY_PER_MINUTE} notifications this minute; at most ${NOTIFY_PER_MINUTE} a minute (try again in ${wait} s)`);
    }
    if (sent.length >= NOTIFY_PER_HOUR) throw new ContractError("refused", `${pluginId} sent ${NOTIFY_PER_HOUR} notifications this hour; at most ${NOTIFY_PER_HOUR} an hour`);
    sent.push(now);
    this.#sent.set(top, sent);
    const record = this.#o.registry.get(pluginId);
    // No quotation marks of any script: a notifier puts the name in quotes, and a name must not close them.
    const name = notifyLine((typeof record?.name === "string" && record.name !== "" ? record.name : pluginId).replace(NAME_QUOTES, ""), 80) || pluginId;
    const update: NotifierUpdate = {
      seq: ++this.#seq, kind: "notification", unseen: 0, at: now,
      notification: { title: notifyLine(n.title, NOTIFY_TITLE_MAX), ...(typeof n.body === "string" && notifyLine(n.body, NOTIFY_BODY_MAX) !== "" ? { body: notifyLine(n.body, NOTIFY_BODY_MAX) } : {}) },
      sender: { pluginId, name, bundled: top === "moss" && record?.source === "bundled" },
    };
    this.#dispatch(update);
    return { ok: true };
  }

  /** The core's own update for the notifiers (never a plugin's: the sender is MOSS's, and no mute or rate holds it back).
   *  `unseen` counts this bot's updates since `answered(bot)`. */
  core(u: { kind: Exclude<NotifierUpdate["kind"], "notification">; bot?: string; session?: string; sessionKind?: SessionKind; failed?: boolean }): void {
    // The count is a bot's, or (a coding session, an agent) the session's own.
    const key = u.bot ?? u.session ?? "";
    const unseen = (this.#unseen.get(key)?.count ?? 0) + 1;
    this.#unseen.set(key, { count: unseen, who: u.bot === undefined ? { session: key } : { bot: u.bot } });
    // Which phones this is for (push-routing.ts, the one place the rule is written): a bot's update to the phones paired as
    // MOSS, a coding or agent session's to those paired as MOSS Code, and to every phone when none is of that app.
    const phones = this.#o.phones === undefined ? undefined : phonesToWake({ ...(u.sessionKind === undefined ? {} : { sessionKind: u.sessionKind }), ...(u.bot === undefined ? {} : { bot: u.bot }) }, this.#o.phones());
    this.#dispatch({
      seq: ++this.#seq, kind: u.kind, unseen, at: this.#o.clock.now(),
      ...(u.bot === undefined ? {} : { bot: u.bot }), ...(u.session === undefined ? {} : { session: u.session }),
      ...(u.sessionKind === undefined ? {} : { sessionKind: u.sessionKind }),
      ...(phones === undefined ? {} : { phones }),
      ...(u.failed === undefined ? {} : { failed: u.failed }),
      sender: { pluginId: "moss", name: "MOSS", bundled: true },
    });
  }

  /** The user caught up with a conversation (a message, a card, a question answered, what it said read), or it is gone: `key` is
   *  the bot's id, or a coding session's or an agent's own id. Its count starts again, and every notifier is told to take its
   *  banners away (`clear`), one the person has since changed for another too: this one's alone, what the others wait for stays. */
  answered(key: string): void {
    const known = this.#unseen.get(key);
    if (known === undefined) return;
    this.#unseen.delete(key);
    // A notifier can disappear while its last delivery is still running: what waits is dropped in every queue, not only in those of the notifiers there now.
    for (const lane of this.#lanes.values()) {
      for (const [about, u] of lane.waiting) if (u.kind !== "notification" && (u.bot ?? u.session) === key) lane.waiting.delete(about);
      if (lane.handoffs !== undefined) lane.handoffs = lane.handoffs.filter((u) => (u.bot ?? u.session) !== key);
      if (lane.current !== undefined && (lane.current.bot ?? lane.current.session) === key) lane.answered = true;
    }
    this.#eachLane((lane, pluginId, handler) => {
      lane.clears.set(key, known.who);
      if (!lane.running) void this.#drain(lane, pluginId, handler);
    });
  }

  /** Hands an update to the desktop notifier the person chose and to every other channel, one call at a time each, the latest about each thing while one runs. */
  #dispatch(update: NotifierUpdate): void {
    const desktop = serviceChoice(this.#o.registry, "desktop.notifier")?.active?.pluginId;
    this.#eachLane((lane, pluginId, handler, id) => {
      if (id === "desktop" && desktop !== undefined && pluginId !== desktop) return;
      const about = aboutOf(update), older = lane.waiting.get(about);
      // A newer update replaces the one waiting, but never takes its phones away: the two's phones are woken together.
      // (Taken out first: the waiting ones go in the order they happened.)
      lane.waiting.delete(about);
      lane.waiting.set(about, older === undefined ? update : mergePhones(update, older));
      if (!lane.running) void this.#drain(lane, pluginId, handler);
    });
  }

  #eachLane(fn: (lane: Lane, pluginId: string, handler: string, id: unknown) => void): void {
    for (const e of this.#o.registry.entries("notifiers")) {
      if (e.state !== "active") continue;
      const handler = (e.value as { handler?: unknown } | null)?.handler;
      if (typeof handler !== "string") continue;
      const key = `${e.pluginId}\u0000${handler}`;
      const lane: Lane = this.#lanes.get(key) ?? { running: false, waiting: new Map(), clears: new Map() };
      lane.desktop = e.value.id === "desktop";
      this.#lanes.set(key, lane);
      fn(lane, e.pluginId, handler, (e.value as { id?: unknown }).id);
    }
  }

  /** A failed desktop delivery gets one attempt by the active bundled
   * notifier. Use its own queue, identity and current grants. */
  #handoff(update: NotifierUpdate, failed: string): void {
    const registry = this.#o.registry;
    const target = serviceChoice(registry, "desktop.notifier")?.fillers.find(c =>
      c.pluginId !== failed && registry.get(c.pluginId)?.source === "bundled");
    const handler = (target?.value as { handler?: unknown } | undefined)?.handler;
    if (!target || typeof handler !== "string") return;
    const key = target.pluginId + "\u0000" + handler;
    const lane: Lane = this.#lanes.get(key) ?? { running: false, waiting: new Map(), clears: new Map() };
    this.#lanes.set(key, lane);
    (lane.handoffs ??= []).push(update);
    if (!lane.running) void this.#drain(lane, target.pluginId, handler);
  }

  async #drain(lane: Lane, pluginId: string, handler: string): Promise<void> {
    lane.running = true;
    const call = async (method: "notify" | "clear", args: unknown): Promise<void> => {
      const host = this.#o.host();
      if (host === undefined) throw new Error("the plugin host isn't up");
      await host.invoke({ pluginId, handler, method, args, caller: { kind: "plugin", pluginId } });
    };
    try {
      for (;;) {
        const [clear] = lane.clears;
        if (clear !== undefined) {
          lane.clears.delete(clear[0]);
          await call("clear", clear[1]).catch(() => {});
          continue;
        }
        const [next] = lane.waiting, handoff = next === undefined ? lane.handoffs?.shift() : undefined;
        const update = next?.[1] ?? handoff;
        if (update === undefined) return;
        if (next !== undefined) lane.waiting.delete(next[0]);
        lane.answered = false;
        lane.current = update;
        try {
          // Checked here, when the call is made: a grant taken away while an update waited is not used.
          await call("notify", forNotifier(update, this.#o.grants?.(pluginId)));
        } catch (err) {
          if (!handoff && !lane.answered && lane.desktop) this.#handoff(update, pluginId);
          // A notifier that fails is worth a line, never the notification's words.
          this.#o.log?.(`[notify] ${pluginId}'s notifier didn't take update ${update.seq}: ${err instanceof Error ? err.name : "error"}`);
        } finally {
          lane.current = undefined;
        }
      }
    } finally {
      lane.running = false;
    }
  }

  /** Whether what the notifier `pluginId` is now handling is in front of the person already. */
  #seenNow(pluginId: string): boolean {
    for (const [key, lane] of this.#lanes) {
      const u = lane.current;
      if (key.startsWith(`${pluginId}\u0000`) && u !== undefined && u.kind !== "notification" && this.#o.inSight?.({ ...(u.bot === undefined ? {} : { bot: u.bot }), ...(u.session === undefined ? {} : { session: u.session }) }) === true) return true;
    }
    return false;
  }

  /** Whether the notifier `pluginId` is now handling a plugin's notification (its desktop calls are for one). */
  #forPluginNotification(pluginId: string): boolean {
    for (const [key, lane] of this.#lanes) if (key.startsWith(`${pluginId}\u0000`) && lane.current?.kind === "notification") return true;
    return false;
  }

  /** The door's id for a notifier's banner: its plugin's, so two notifiers never replace each other's. */
  static doorId(pluginId: string, id: string): string {
    return `${pluginId}:${id}`.slice(0, 128);
  }

  /** Whether `pluginId` may use the desktop door: the bundled `moss` tree's own process (the router's `where`) and a
   *  plugin of that tree that contributes an active `notifiers` entry itself, never any other child of the tree (the
   *  model plugins, the web plugin, the rest share its process). */
  #isNotifier(ctx: { pluginId: string; process: string }): boolean {
    if (ctx.process !== "moss" || topPluginIdOf(ctx.pluginId) !== "moss") return false;
    return this.#o.registry.entries("notifiers").some((e) => e.pluginId === ctx.pluginId && e.state === "active");
  }

  #door(ctx: { pluginId: string; process: string }): void {
    if (!this.#isNotifier(ctx)) throw new ContractError("refused", `${ctx.pluginId} isn't a notifier: the desktop door is the bundled notifier's alone`);
  }

  /** The plugin API handlers: `notify.send` and the desktop door. */
  apiHandlers(): ApiHandlers {
    return {
      "notify.send": (ctx, args) => this.send(ctx.pluginId, args[0]),
      "desktop.show": (ctx, args) => {
        this.#door(ctx);
        const b = (args[0] ?? {}) as { id?: unknown; title?: unknown; body?: unknown; session?: unknown; urgent?: unknown; silent?: unknown };
        if (typeof b.id !== "string" || b.id === "" || typeof b.title !== "string") throw new ContractError("invalid", "desktop.show needs an id and a title");
        const forPlugin = this.#forPluginNotification(ctx.pluginId);
        if (forPlugin && this.#cardWaiting()) return { shown: false };
        // The program that shows it (the background host) knows only its own windows; the engine knows what each app's window shows.
        if (!forPlugin && this.#seenNow(ctx.pluginId)) return { shown: false };
        const id = NotifyService.doorId(ctx.pluginId, b.id), of = !forPlugin && typeof b.session === "string" && b.session !== "" ? [b.session] : [];
        const shown = this.#o.desktop?.notify({
          id, title: notifyLine(b.title, 256),
          ...(typeof b.body === "string" && b.body !== "" ? { body: b.body.slice(0, 4000) } : {}),
          // A plugin's notification never says where a click goes; the core's own updates may.
          ...(of[0] === undefined ? {} : { session: of[0] }),
          ...(b.urgent === true ? { urgent: true } : {}), ...(b.silent === true ? { silent: true } : {}),
        }, b.urgent === true ? of : [], b.urgent === true ? [] : of) ?? false;
        if (shown) {
          const mine = this.#shownBy.get(ctx.pluginId) ?? new Set<string>();
          mine.add(id);
          this.#shownBy.set(ctx.pluginId, mine);
          if (forPlugin) this.#pluginBanners.add(id);
        }
        return { shown };
      },
      "desktop.close": (ctx, args) => {
        this.#door(ctx);
        const id = args[0];
        if (id === undefined) {
          // Every banner this notifier showed, by id: never another notifier's.
          for (const known of this.#shownBy.get(ctx.pluginId) ?? []) {
            this.#pluginBanners.delete(known);
            this.#o.desktop?.close(known);
          }
          this.#shownBy.delete(ctx.pluginId);
          return undefined;
        }
        if (typeof id !== "string") throw new ContractError("invalid", "desktop.close takes a banner's id");
        const door = NotifyService.doorId(ctx.pluginId, id);
        this.#pluginBanners.delete(door);
        this.#shownBy.get(ctx.pluginId)?.delete(door);
        this.#o.desktop?.close(door);
        return undefined;
      },
    };
  }
}
