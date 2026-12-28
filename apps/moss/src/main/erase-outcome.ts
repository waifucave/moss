// What an "Erase everything" came to (the deletion lane). The engine erases after it has stopped and leaves a text-free
// signal beside the home; its next start, whichever app started it, is the signal's only reader (packages/core
// `deletion/erase-home.ts`, `takeEraseSignalAtStart`). It decides from a marker it keeps inside the home (removed first by
// an erase; the home is write-denied to every runner): with the marker there the home is healthy and nothing is said;
// without it, "erased" or "partial" with the kinds of MOSS data left. It writes that result inside the home
// (`run/erase-result.json`), where no runner can write, and MOSS shows it once, in its own fixed words, when it connects.
// Nothing from any file is shown: only the result's known values pick among the app's sentences.
import { lstatSync, readFileSync, unlinkSync, type Stats } from "node:fs";
import { join } from "node:path";
import { windowList, windowWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { windowText as t } from "../shared/window-words";

// The uninstall guide quotes these headings and checks them against the app's English defaults.
const heading = windowWords({
  "moss.bots.erase.fresh": "MOSS is starting fresh on this environment.",
  "moss.bots.erase.partial": "MOSS couldn't erase everything.",
});

export function eraseResultPath(home: string): string {
  return join(home, "run", "erase-result.json");
}

/** The engine's kinds (`ERASE_LEFT_KINDS`) in the app's words; an unknown value is never shown. */
const KINDS = ["bots", "archive", "memory", "other", "conversations", "files", "routines", "plugins", "settings"] as const;

export interface ShownOutcome {
  ok: boolean;
  message: string;
  detail: string;
}

/** The result, once: read and removed; undefined when there is none, or it isn't a plain file of this user's. */
export function takeEraseResult(home: string, uid: number | undefined = process.getuid?.()): ShownOutcome | undefined {
  const path = eraseResultPath(home);
  let st: Stats;
  try {
    st = lstatSync(path);
  } catch {
    return undefined;
  }
  let raw = "";
  const ok = st.isFile() && !st.isSymbolicLink() && (uid === undefined || st.uid === uid) && st.size <= 4096;
  try {
    if (ok) raw = readFileSync(path, "utf8");
    unlinkSync(path);
  } catch {
    return undefined;
  }
  if (!ok) return undefined;
  let r: { result?: unknown; left?: unknown };
  try {
    r = JSON.parse(raw) as typeof r;
  } catch {
    return undefined;
  }
  // True after an erase and on a brand-new install alike (a signal planted beside a new home reads as erased).
  if (r.result === "erased") return { ok: true, message: heading("moss.bots.erase.fresh"), detail: t("moss.bots.erase.freshDetail") };
  if (r.result !== "partial") return undefined;
  const words = [...new Set((Array.isArray(r.left) ? r.left : []).flatMap((k) => {
    const kind = KINDS.find((x) => x === k);
    return kind === undefined ? [] : [t(`moss.bots.erase.${kind}`)];
  }))];
  return {
    ok: false,
    message: heading("moss.bots.erase.partial"),
    detail: words.length > 0 ? t("moss.bots.erase.left", { items: windowList(words, words.join(", ")) }) : t("moss.bots.erase.unknown"),
  };
}
