// Taking a tab over and giving it back (the owner's ruling of 2026-12-10, "take over the browser the agent is controlling";
// spec §12.1): while the person holds a tab the bot's commands on it are refused (`heldByUser`, `service.ts`); this file
// tells the session that owns the tab, in its own conversation, when the person takes it and when they give it back.
//
// * It listens to the browser's own events (`BrowserService.onEvent`: `tab_changed` carries `heldByUser`) and acts on the
//   EDGES of that flag, never on a tab's every url, title or loading change. Every way the flag clears is a give-back to the
//   bot: the person's explicit "Give back", the view hiding the tab, another tab taking the view, the app starting again.
// * Delivery is the engine's own door for notes into a session, nothing new: a `note` on the take (it never starts a turn;
//   a running turn folds it in, an idle session reads it at its next turn) and MOSS's `notice` on the give-back (a note that
//   starts a turn, as `plugin-host/crash-notice.ts`'s does: an idle session wakes, a running one folds it in), so a bot
//   that was waiting on the tab goes on. A bot's tab is told to the bot's main conversation (`BotService.deliverTo`, the
//   door SendMessage uses), a coding session's tab to that session (`DurableSessionHost.deliver`): a tab's owner names no
//   single session of a bot, and the main conversation is where the bot is reached.
// * A held tab that closes before it is given back says so too (the same wake): a bot told to wait for it must not wait for
//   a tab that is gone.
// * Only this computer's tabs of a bot or a session. The person's own tabs and a plugin's have no session to tell.
import type { TabOwner } from "./contract";
import type { DeliveredInput } from "../contracts/session-host";
import type { BrowserEvent } from "./service";

/** The label the notices carry in the session ("[Browser] …"). */
export const HANDBACK_LABEL = "Browser";

/** How much of a page's title and address a notice carries (they are the page's words, not the core's). */
export const HANDBACK_TITLE_MAX = 120;
export const HANDBACK_URL_MAX = 200;

/** A page-derived word in one line: control characters and line breaks become spaces, the length is capped. */
export function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const titleOf = (title: string): string => oneLine(title, HANDBACK_TITLE_MAX) || "untitled";
const urlOf = (url: string): string => oneLine(url, HANDBACK_URL_MAX) || "about:blank";

/** What the bot reads when the person takes its tab. */
export function tabTakenText(tab: { title: string; url: string }): string {
  return `The person took over the browser tab ${titleOf(tab.title)} (${urlOf(tab.url)}); your commands on it wait until they give it back.`;
}

/** What the bot reads when the person gives the tab back. */
export function tabGivenBackText(tab: { title: string; url: string }): string {
  return `The person gave the tab back; it is now at ${urlOf(tab.url)} (${titleOf(tab.title)}). Read the page again before acting.`;
}

/** What the bot reads when the tab it was told to wait for closed while the person held it. */
export function tabClosedWhileHeldText(tab: { title: string; url: string }): string {
  return `The person closed the browser tab ${titleOf(tab.title)} (${urlOf(tab.url)}) they had taken over; it is gone. Open a new tab if you still need one.`;
}

export interface HandbackOptions {
  /** This computer's name: only its own tabs are told. */
  computer: string;
  /** Puts an input into the session that owns a tab: a bot's main conversation, or a coding session. A tab whose owner has
   *  no session here (the person's, a plugin's) is never passed. May reject (the session is gone, its computer asleep). */
  deliver(owner: Extract<TabOwner, { kind: "bot" | "session" }>, input: DeliveredInput): Promise<unknown>;
  log?(line: string): void;
}

export interface Handback {
  /** One browser event (`BrowserService.onEvent`'s). Never throws. */
  tabEvent(event: BrowserEvent): void;
  /** Stops telling anyone (the daemon is stopping). */
  stop(): void;
  /** Resolves when the notices handed over so far have been delivered or refused; for tests. */
  settled(): Promise<void>;
}

export function tabHandback(o: HandbackOptions): Handback {
  const log = o.log ?? (() => {});
  /** The tabs held now, with what a close needs to say (the last title and address seen). */
  const held = new Map<string, { owner: Extract<TabOwner, { kind: "bot" | "session" }>; title: string; url: string }>();
  let chain: Promise<void> = Promise.resolve();
  let stopped = false;

  const tell = (owner: Extract<TabOwner, { kind: "bot" | "session" }>, input: DeliveredInput): void => {
    // One at a time, in the order they happened: a take is never overtaken by its give-back.
    chain = chain.then(async () => {
      if (stopped) return;
      try {
        await o.deliver(owner, input);
      } catch (err) {
        log(`browser: the ${owner.kind === "bot" ? `bot ${owner.bot}` : `session ${owner.session}`} wasn't told about its tab: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  };

  return {
    tabEvent(event) {
      if (stopped) return;
      try {
        if (event.type === "tab_closed") {
          const was = held.get(event.id);
          held.delete(event.id);
          if (was !== undefined && event.computer === o.computer) tell(was.owner, { from: "notice", label: HANDBACK_LABEL, text: tabClosedWhileHeldText(was) });
          return;
        }
        const tab = event.tab;
        if (tab.computer !== o.computer || (tab.owner.kind !== "bot" && tab.owner.kind !== "session")) return;
        const owner = tab.owner;
        const was = held.has(tab.id);
        if (tab.heldByUser === was) {
          // No edge: keep what a close would say.
          if (was) held.set(tab.id, { owner, title: tab.title, url: tab.url });
          return;
        }
        if (tab.heldByUser) {
          held.set(tab.id, { owner, title: tab.title, url: tab.url });
          tell(owner, { from: "note", label: HANDBACK_LABEL, text: tabTakenText(tab), by: { kind: "core" } });
        } else {
          held.delete(tab.id);
          tell(owner, { from: "notice", label: HANDBACK_LABEL, text: tabGivenBackText(tab) });
        }
      } catch (err) {
        log(`browser: a tab event wasn't handled: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    stop() {
      stopped = true;
      held.clear();
    },
    settled: () => chain,
  };
}
