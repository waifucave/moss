import { windowText } from "./window-text";
// The grey words of a coding session's empty box: one short hint at a time, of what can be done just now. The next one comes with a moment (the
// session is opened, a turn begins or ends, the box is empty again after a message that joined a running turn), never by itself.
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { IconReturn } from "./icons";

export type HintId = "compact" | "commands" | "attach" | "rewind" | "diff" | "add-dir" | "queue" | "queue-only" | "btw" | "stop" | "card";

const onMac = (): boolean => typeof navigator !== "undefined" && /mac/i.test(navigator.platform);
const Key = ({ children }: { children: ReactNode }) => <kbd className="cl-composer__key">{children}</kbd>;
const RETURN = <Key><IconReturn /></Key>;

/** `⌘U`, or `Ctrl+U`. */
export const writtenMod = (key: string, mac = onMac()): string => `${mac ? "\u2318" : "Ctrl+"}${key}`;

/** What the box shows, its keys drawn as signs, and the whole sentence a screen reader says instead. */
const hints = (mac: boolean): Readonly<Record<HintId, { shows: ReactNode; says: string }>> => ({
  commands: { shows: <>{windowText("moss.composer.ui.typeForCommands")}</>, says: windowText("moss.composer.hint.commands") },
  attach: { shows: <><Key>{mac ? "\u2318" : "Ctrl+"}</Key><Key>U</Key> {windowText("moss.composer.ui.toAttachFiles")}</>, says: windowText("moss.composer.hint.attach", { mod: mac ? "Command" : "Control" }) },
  rewind: { shows: <>{windowText("moss.composer.ui.rewindToTakeFilesBack")}</>, says: windowText("moss.composer.hint.rewind") },
  diff: { shows: <>{windowText("moss.composer.ui.diffToSeeTheChanges")}</>, says: windowText("moss.composer.hint.diff") },
  "add-dir": { shows: <>{windowText("moss.composer.ui.addDirForAnotherFolder")}</>, says: windowText("moss.composer.hint.add-dir") },
  compact: { shows: <>{windowText("moss.composer.ui.compactToMakeRoom")}</>, says: windowText("moss.composer.hint.compact") },
  queue: { shows: <><Key>{mac ? "\u2318" : "Ctrl+"}</Key>{RETURN} {windowText("moss.composer.ui.toQueue")}</>, says: windowText("moss.composer.hint.queue", { mod: mac ? "Command" : "Control" }) },
  "queue-only": { shows: <>{RETURN} {windowText("moss.composer.ui.toQueue")}</>, says: windowText("moss.composer.hint.queue-only") },
  btw: { shows: <>{windowText("moss.composer.ui.btwToAskOnTheSide")}</>, says: windowText("moss.composer.hint.btw") },
  card: { shows: <>{windowText("moss.composer.ui.answerTheCardToGoOn")}</>, says: windowText("moss.composer.hint.card") },
  stop: { shows: <><Key>Esc</Key> {windowText("moss.composer.ui.toStop")}</>, says: windowText("moss.composer.hint.stop") },
});
export const hintOf = (id: HintId, mac = onMac()): { shows: ReactNode; says: string } => hints(mac)[id];

/** The hint for a new moment: a full context before all; the way to the commands every other time, so it is the one that comes most often; between
 *  them the one of `can` (in its order) this session saw longest ago, never the last again while there is another. `seen`: what it saw, the
 *  newest at the end. */
export function nextHint(can: readonly HintId[], seen: readonly HintId[]): HintId | undefined {
  const others = can.filter((h) => h !== seen.at(-1));
  if (others.length === 0) return can[0];
  if (others.includes("compact")) return "compact";
  if (others.includes("commands") && seen.findLast((h) => h !== "compact") !== "commands") return "commands";
  return others.reduce((a, b) => (seen.lastIndexOf(b) < seen.lastIndexOf(a) ? b : a));
}

/** What each session saw, while the window is open. */
const SEEN = new Map<string, HintId[]>();
const SESSIONS_MAX = 200;

/** `moment` changes when one does; `can`: the hints that hold now, none while that isn't known. */
export function useHint(session: string, moment: string, can: readonly HintId[]): HintId | undefined {
  const [shown, setShown] = useState<HintId | undefined>(undefined);
  const at = useRef<string | undefined>(undefined);
  const now = `${session}\n${moment}`;
  const full = can.includes("compact");
  const was = useRef(full);
  useLayoutEffect(() => {
    // How full the context is comes just after the turn's end: that is still its moment.
    const filled = full && !was.current;
    was.current = full;
    if (at.current === now && !filled && shown !== undefined && can.includes(shown)) return;
    const seen = SEEN.get(session) ?? [];
    const next = nextHint(can, seen);
    setShown(next);
    if (next === undefined) return;
    at.current = now;
    SEEN.delete(session);
    SEEN.set(session, [...seen.filter((h) => h !== next), next]);
    if (SEEN.size > SESSIONS_MAX) SEEN.delete(SEEN.keys().next().value!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, can.join()]);
  return shown !== undefined && can.includes(shown) ? shown : undefined;
}
