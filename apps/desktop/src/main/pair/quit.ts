// Quit (spec §3.1, revision 13): the menu bar's or tray's Quit and the app's own (⌘Q) stop both halves. On a
// computer running bots, routines or agents, Quit first says what will stop and offers Hand over and quit, which
// releases the lease at once so another computer takes the bots (§6.4); with no other computer to take them, it says
// they stay offline until this one is back. Pure: the question is data, which the main process shows as a native
// dialog and the tests read. The window passes its current language at each question.
import { nativeText } from "../native-words";
import type { StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { PairStatus } from "@waifucave/moss-protocol";

export type QuitChoice = "quit" | "handover" | "cancel";

export interface QuitQuestion {
  /** Nothing would stop: quit without asking. */
  ask: boolean;
  message: string;
  detail: string;
  /** In the order they show; the first is the default. */
  buttons: readonly { id: QuitChoice; label: string }[];
}

function named(items: readonly string[], limit: number, t: ReturnType<typeof nativeText>): string {
  const names = items.slice(0, limit).join(t("dialog.separator"));
  return items.length <= limit ? names : t("dialog.more", { names, count: String(items.length - limit) });
}

function together(items: readonly string[], t: ReturnType<typeof nativeText>): string {
  return items.length === 1 ? items[0]! : t("dialog.and", { first: items.slice(0, -1).join(t("dialog.separator")), last: items[items.length - 1]! });
}

function noQuestion(t: ReturnType<typeof nativeText>): QuitQuestion {
  return { ask: false, message: "", detail: "", buttons: [{ id: "quit", label: t("quit.quit") }] };
}

/** A missing or unreadable status falls back to a plain Quit. */
export function quitQuestion(raw: unknown, strings?: StringTable): QuitQuestion {
  const t = nativeText(strings);
  const parsed = raw === undefined ? undefined : PairStatus.safeParse(raw);
  const status = parsed?.success === true ? parsed.data : undefined;
  if (!status || (!status.bots.length && !status.routines && !status.agents)) return noQuestion(t);

  const running: string[] = [];
  if (status.bots.length) running.push(t("quit.bots", { count: String(status.bots.length), names: named(status.bots, 3, t) }));
  if (status.routines) running.push(t("quit.routines", { count: String(status.routines) }));
  if (status.agents) running.push(t("quit.agents", { count: String(status.agents) }));
  const lines = [t("quit.running", { list: together(running, t) })];
  const buttons: { id: QuitChoice; label: string }[] = [];
  if (status.bots.length) {
    lines.push(t(status.canHandOver ? "quit.handover-detail" : "quit.offline"));
    if (status.canHandOver) buttons.push({ id: "handover", label: t("quit.handover") });
  }
  buttons.push({ id: "quit", label: t("quit.quit") }, { id: "cancel", label: t("dialog.cancel") });
  return { ask: true, message: t("quit.title"), detail: lines.join("\n\n"), buttons };
}

/** Keep open during logout prevents the Mac from ending the session. Say so before the person decides. */
export function unsavedQuitQuestion(titles: readonly string[], source?: string, ends = false, strings?: StringTable, /** Those of `titles` whose work has its copy: nothing is said to be lost. */ kept: readonly string[] = []): QuitQuestion {
  const t = nativeText(strings);
  if (!titles.length) return noQuestion(t);
  const update = source === "update", lost = [...titles];
  for (const title of kept) if (lost.includes(title)) lost.splice(lost.indexOf(title), 1);
  const line = (key: "unsaved.update-detail" | "unsaved.quit-detail" | "unsaved.kept-detail", of: readonly string[]): string[] => {
    if (of.length === 0) return [];
    const shown = [...new Set(of.filter((title) => title !== ""))];
    const which = shown.length === 0 ? t("dialog.panel") : shown.length > 2 ? named(shown, 2, t) : together(shown, t);
    return [t(key, { which, count: Math.max(1, shown.length) })];
  };
  const detail = [...line(update ? "unsaved.update-detail" : "unsaved.quit-detail", lost), ...line("unsaved.kept-detail", kept)].join("\n\n");
  return {
    ask: true, message: t(update ? "unsaved.update-title" : "unsaved.quit-title"),
    detail: !update && ends ? detail + "\n\n" + t("unsaved.logout") : detail,
    buttons: [{ id: "cancel", label: t("unsaved.keep") }, { id: "quit", label: t(update ? "unsaved.update" : "unsaved.quit") }],
  };
}

/** How long after the Mac said it is shutting down or logging out a quit still counts as the system's: it asks every app to quit right after it said so. */
export const SYSTEM_ENDS_MS = 60_000;

/** Whether a quit the Mac asks for is the system ending the app (a logout, a restart, a shutdown) and not the person's (the Dock's Quit): nobody is at a question
 *  about the bots then, and the engine isn't told to quit. It gets the system's own signal where it ends with the session, and runs on where it is meant to.
 *  `saidAt`: when the Mac said it (0: it didn't). */
export function systemEnds(saidAt: number, now: number): boolean {
  return saidAt > 0 && now - saidAt < SYSTEM_ENDS_MS;
}

/** Whether the app may go on to quit or restart, asking once first when a panel holds unsaved work. `ask` shows the question (a native
 *  dialog, or a test's answer) and answers the button's id. A logout or shutdown, and a quit another process asked for (`launcher`,
 *  `smoke`), never ask: no person is at a card, and a system waiting on one only kills the app. */
export async function mayLeave(o: { strings?: StringTable; shuttingDown: boolean; source: string; titles: readonly string[]; kept?: readonly string[]; ends?: boolean; ask: (q: QuitQuestion) => Promise<QuitChoice>; log?: (line: string) => void }): Promise<boolean> {
  if (o.shuttingDown || o.source === "launcher" || o.source === "smoke" || o.source === "signal") return true;
  const q = unsavedQuitQuestion(o.titles, o.source, o.ends, o.strings, o.kept);
  if (!q.ask) return true;
  const answer = await o.ask(q);
  o.log?.(`quit (${o.source}): unsaved work in ${o.titles.length} panel(s), ${answer === "cancel" ? "kept open" : "quit anyway"}`);
  return answer !== "cancel";
}
