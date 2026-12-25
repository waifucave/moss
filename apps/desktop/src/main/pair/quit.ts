// Quit (spec §3.1, revision 13): the menu bar's or tray's Quit and the app's own (⌘Q) stop both halves. On a
// computer running bots, routines or agents, Quit first says what will stop and offers Hand over and quit, which
// releases the lease at once so another computer takes the bots (§6.4); with no other computer to take them, it says
// they stay offline until this one is back. Pure: the question is data, which the main process shows as a native
// dialog and the tests read. The strings move to `moss.` keys in E-M2.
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

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function names(bots: readonly string[]): string {
  if (bots.length <= 3) return bots.join(", ");
  return `${bots.slice(0, 3).join(", ")} and ${bots.length - 3} more`;
}

/** What Quit asks, from `pair.status` as the daemon sent it. With no status (the daemon is down) there is nothing to
 *  ask, and a status that isn't one (lane B's `PairStatus`) falls back to a plain Quit. */
export function quitQuestion(raw: unknown): QuitQuestion {
  const parsed = raw === undefined ? undefined : PairStatus.safeParse(raw);
  const status = parsed?.success === true ? parsed.data : undefined;
  if (status === undefined || (status.bots.length === 0 && status.routines === 0 && status.agents === 0)) {
    return { ask: false, message: "", detail: "", buttons: [{ id: "quit", label: "Quit" }] };
  }
  const running: string[] = [];
  if (status.bots.length > 0) running.push(`${count(status.bots.length, "bot", "bots")} (${names(status.bots)})`);
  if (status.routines > 0) running.push(count(status.routines, "routine", "routines"));
  if (status.agents > 0) running.push(count(status.agents, "agent", "agents"));
  const list = running.length === 1 ? running[0]! : `${running.slice(0, -1).join(", ")} and ${running[running.length - 1]}`;
  const lines = [`This environment is running ${list}. Quitting stops them here.`];
  if (status.bots.length > 0) {
    lines.push(status.canHandOver
      ? "Hand over and quit lets another of your environments take the bots right away."
      : "No other environment can take the bots, so they stay offline until this one is back.");
  }
  const buttons: { id: QuitChoice; label: string }[] = [];
  if (status.bots.length > 0 && status.canHandOver) buttons.push({ id: "handover", label: "Hand over and quit" });
  buttons.push({ id: "quit", label: "Quit" }, { id: "cancel", label: "Cancel" });
  return { ask: true, message: "Quit MOSS Code?", detail: lines.join("\n\n"), buttons };
}

/** What Keep open means while the Mac is ending the session. */
export const KEPT_OPEN_AT_END = "If you keep MOSS open, the Mac won't log out, restart or shut down. It can take up to a minute to say so.";

/** What Quit asks when a panel holds work the person has not saved (`useHoldAwake`): which panels, by the title they show, and
 *  Quit anyway / Cancel (the tone of the panel's own "Close anyway"). `titles` is empty when nothing is held: no question.
 *  `ends`: the Mac asks because it is logging out, restarting or shutting down. Electron has no way to tell it "cancelled", so after Keep open
 *  the Mac waits out its 45 seconds, showing nothing, before it says it stopped: the question says that beforehand. */
export function unsavedQuitQuestion(titles: readonly string[], source?: string, ends = false): QuitQuestion {
  const shown = [...new Set(titles.filter((t) => t !== ""))];
  if (titles.length === 0) return { ask: false, message: "", detail: "", buttons: [{ id: "quit", label: "Quit" }] };
  const which = shown.length === 0 ? "A panel" : shown.length === 1 ? shown[0]! : shown.length === 2 ? `${shown[0]} and ${shown[1]}` : `${shown.slice(0, 2).join(", ")} and ${shown.length - 2} more`;
  const has = shown.length > 1 ? "have" : "has";
  // An update that restarts the app (source `update`) says so; Quit says Quit.
  if (source === "update") return { ask: true, message: "Update MOSS now?", detail: `${which} ${has} changes that aren't saved. Updating restarts MOSS and loses them.`, buttons: [{ id: "cancel", label: "Keep open" }, { id: "quit", label: "Update anyway" }] };
  return { ask: true, message: "Quit MOSS?", detail: `${which} ${has} changes that aren't saved. Quitting loses them.${ends ? `\n\n${KEPT_OPEN_AT_END}` : ""}`, buttons: [{ id: "cancel", label: "Keep open" }, { id: "quit", label: "Quit anyway" }] };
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
export async function mayLeave(o: { shuttingDown: boolean; source: string; titles: readonly string[]; ends?: boolean; ask: (q: QuitQuestion) => Promise<QuitChoice>; log?: (line: string) => void }): Promise<boolean> {
  if (o.shuttingDown || o.source === "launcher" || o.source === "smoke" || o.source === "signal") return true;
  const q = unsavedQuitQuestion(o.titles, o.source, o.ends);
  if (!q.ask) return true;
  const answer = await o.ask(q);
  o.log?.(`quit (${o.source}): unsaved work in ${o.titles.length} panel(s), ${answer === "cancel" ? "kept open" : "quit anyway"}`);
  return answer !== "cancel";
}
