// Desktop notifications (moss/notifications, spec §10): a `notifiers` entry that runs on each computer (`runsOn:
// "each"`) and shows the OS's own notification when something happens the user hasn't seen. The core never hands a
// notifier a message's, a card's or a question's text (lane B's `NotifierUpdate`), so the words are what happened and
// who: "Alpha · Sent you a message", "Alpha · Needs your OK". Only a plugin's `notify.send` carries a title and a body,
// and its banner names the plugin first and marks a third-party one as a plugin, so no plugin can speak as a bot or
// as MOSS: a plugin named "Luna" shows as "Plugin “Luna”: …", never as the bot Luna.
//
// One notification per bot and kind, replaced as more arrive, so a busy bot never stacks a column of banners; how many
// things wait is the core's own count (`unseen`), never one this notifier keeps (the core coalesces updates, so a
// notifier sees gaps); the user catching up with a bot (`clear`) takes that bot's away and no other's. Nothing shows while the
// app says the user is already looking (the app shows it there). The OS draws the banner and decides
// its sound; this plugin only asks the local app to show it, through `DesktopNotifications` (lane E's app, a port
// until its API exists).

import { t } from "./strings";

/** What the core hands a notifier (lane B's `NotifierUpdate`, mirrored until #157 merges). */
export interface NotifierUpdate {
  seq: number;
  kind: "message" | "card" | "question" | "routine-result" | "agent-finished" | "notification";
  unseen: number;
  bot?: string;
  session?: string;
  /** The kind of session the update is about (the core's own updates). */
  sessionKind?: "bot" | "side-thread" | "agent" | "coding";
  at: number;
  notification?: { title: string; body?: string };
  /** Who sent it: the plugin whose `notify.send` asked for a `notification`, or `moss` for the core's own updates
   *  and notices. Required (B-M1's review); `bundled: false` marks a plugin outside the bundled `moss` tree. */
  sender: NoticeSender;
  /** A routine's result: whether the routine failed (a field asked of lanes B and D). Absent, the notifier can't tell,
   *  and shows the result when routine failures are on. */
  failed?: boolean;
}

/** The plugin's own settings (moss.json), as Settings → Notifications shows them. Each defaults to on. */
export interface NotifyPrefs {
  /** Cards and questions waiting for the user. */
  needsYou: boolean;
  /** An agent a bot started has finished. */
  agentDone: boolean;
  /** The OS plays its notification sound; off, the banners are silent. */
  sounds: boolean;
}

export const DEFAULT_PREFS: NotifyPrefs = { needsYou: true, agentDone: true, sounds: true };

/** Whether the user wants a banner for this update. A message and a plugin's own notification always show. */
export function wanted(update: NotifierUpdate, prefs: NotifyPrefs): boolean {
  switch (update.kind) {
    case "card":
    case "question":
      return prefs.needsYou;
    case "agent-finished":
      return prefs.agentDone;
    default:
      return true;
  }
}

/** A notification's sender (lane B's, mirrored until B-M1 merges). */
export interface NoticeSender {
  pluginId: string;
  /** The plugin's name, as its manifest gives it. */
  name: string;
  /** False for a plugin outside the bundled `moss` tree, which the banner marks (the SDK's `NotifierUpdate.sender`). */
  bundled: boolean;
}

/** One banner, as the local app's OS notification takes it. */
export interface DesktopNotice {
  /** The same id replaces the banner already showing (the OS's tag or replace id). */
  id: string;
  title: string;
  body?: string;
  /** Where a click takes the user: the app, at this bot's session. */
  open?: { bot?: string; session?: string };
  /** A request that waits on the user (a card, a question) stays until they act, where the OS allows. */
  urgent: boolean;
  /** No sound (the `sounds` setting off). */
  silent: boolean;
}

/** The local app's notifications: Electron's `Notification` in the main process (lane E). */
export interface DesktopNotifications {
  show(notice: DesktopNotice): void | Promise<void>;
  close(id: string): void | Promise<void>;
  /** The app is in front and shows this already: no banner. Absent, every update shows. */
  showing?(update: { bot?: string; session?: string; kind: NotifierUpdate["kind"] }): boolean | Promise<boolean>;
}

export interface DesktopNotifierOptions {
  desktop: DesktopNotifications;
  /** A bot's name from its id (`bots.read`); the id itself when absent or unknown. */
  botName?: (bot: string) => string | undefined | Promise<string | undefined>;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  /** The user's settings now; every one on when absent. */
  prefs?: () => NotifyPrefs;
}

const KINDS_THAT_WAIT = new Set<NotifierUpdate["kind"]>(["card", "question"]);
/** A plugin's title and body are shown as they are, cut to what a banner holds. */
const MAX_TITLE = 120;
const MAX_BODY = 400;
/** The banners remembered, to be taken away: the oldest is let go past this. */
const MAX_SHOWN = 200;

/** Bidi controls a shown name may not carry (one would turn the title around its colon). */
const BIDI = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** Quotation marks of every script (straight and curly, guillemets, CJK corner brackets, fullwidth): a name can't
 *  close the quotes the banner puts around it (`Plugin “<name>”:`) and open a sentence of its own. */
export const QUOTES = /[\p{Pi}\p{Pf}"'`\u00ab\u00bb\u2018-\u201f\u2039\u203a\u2e42\u300c-\u300f\u301d-\u301f\ufe41-\ufe44\uff02\uff07\uff62\uff63]/gu;

function shownName(name: string): string {
  return name.replace(BIDI, "").replace(QUOTES, "").replace(/\s+/g, " ").trim();
}

function cut(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

/** The banner's words for an update. Pure. */
export function noticeWords(update: NotifierUpdate, name: string | undefined): { title: string; body?: string } {
  const waiting = update.unseen > 1 ? t("moss.notifications.unseen", { count: update.unseen }) : null;
  const withWaiting = (body: string | undefined) => (waiting ? (body ? `${body} · ${waiting}` : waiting) : body);
  if (update.kind === "notification") {
    const n = update.notification;
    const own = n ? cut(n.title, MAX_TITLE) : "";
    const body = n?.body ? cut(n.body, MAX_BODY) : undefined;
    // The core's own notices (sender `moss`) come under MOSS's name; a bundled child's under its name; a
    // third-party plugin's under its name, quoted and marked as a plugin, first so a cut title keeps the mark. A
    // sender missing (an older core) counts as third-party.
    const sender = update.sender as NoticeSender | undefined;
    if (sender?.pluginId === "moss") return { title: own || t("moss.notifications.fallbackTitle"), body: withWaiting(body) };
    const name = cut(shownName(sender?.name ?? "") || sender?.pluginId || t("moss.notifications.aPlugin"), 40);
    const thirdParty = sender?.bundled !== true;
    const from = thirdParty ? t("moss.notifications.plugin", { plugin: name }) : name;
    return { title: own ? t("moss.notifications.fromPlugin", { from, title: own }) : from, body: withWaiting(body) };
  }
  const who = name ?? t("moss.notifications.aBot");
  const kind = {
    message: "moss.notifications.message",
    card: "moss.notifications.card",
    question: "moss.notifications.question",
    "routine-result": "moss.notifications.routine",
    "agent-finished": "moss.notifications.agent",
  }[update.kind];
  return { title: who, body: withWaiting(t(kind)) };
}

/** Which banner an update replaces: one per bot and kind; each plugin notification its own. */
export function noticeId(update: NotifierUpdate): string {
  if (update.kind === "notification") return `notification:${update.seq}`;
  return `${update.kind}:${update.bot ?? "-"}`;
}

export class DesktopNotifier {
  /** The banners shown and not yet taken away, each with the bot it is about. */
  private readonly shown = new Map<string, string | undefined>();
  private lastSeq = -1;

  constructor(private readonly options: DesktopNotifierOptions) {}

  /** The `notify` handler. Older updates than one already shown are dropped (the core coalesces; order is by seq). */
  async notify(update: NotifierUpdate): Promise<void> {
    if (update.seq <= this.lastSeq) return;
    this.lastSeq = update.seq;
    // A coding session's or an agent's update is for the phone (MOSS Code's push): on this computer the app's own marks and the
    // engine's own notices (desk-notices.ts) say it, and a banner here would have no name to show (it names a bot, and these name none).
    if (update.sessionKind === "coding" || update.sessionKind === "agent") return;
    const prefs = this.options.prefs?.() ?? DEFAULT_PREFS;
    if (!wanted(update, prefs)) return;
    const id = noticeId(update);
    try {
      if (await this.options.desktop.showing?.({ bot: update.bot, session: update.session, kind: update.kind })) return;
      const name = update.bot ? ((await this.options.botName?.(update.bot)) ?? update.bot) : undefined;
      const words = noticeWords(update, name);
      await this.options.desktop.show({
        id,
        ...words,
        open: update.bot || update.session ? { bot: update.bot, session: update.session } : undefined,
        urgent: KINDS_THAT_WAIT.has(update.kind),
        silent: !prefs.sounds,
      });
      this.shown.delete(id);
      this.shown.set(id, update.bot);
      if (this.shown.size > MAX_SHOWN) this.shown.delete(this.shown.keys().next().value!);
    } catch (error) {
      // A banner that could not show is not worth more than a line in the plugin's log; never its words.
      this.options.log?.("warn", `a desktop notification could not show (${update.kind}): ${error instanceof Error ? error.name : "error"}`);
    }
  }

  /** The `clear` handler: the user caught up with one bot, whose banners go; with no name (an older core), every one. */
  async clear(who?: { bot?: string; session?: string } | null): Promise<void> {
    const everyone = who?.bot === undefined && who?.session === undefined;
    for (const [id, bot] of [...this.shown]) {
      if (!everyone && (bot === undefined || bot !== who?.bot)) continue;
      this.shown.delete(id);
      try {
        await this.options.desktop.close(id);
      } catch {
        // Already gone (the user dismissed it).
      }
    }
  }
}
