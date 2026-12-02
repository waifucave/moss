// The person's read rules as the daemon reads them now (`<MOSS home>/sdk/settings.json` `permissions.deny`, the file the
// coding agent's user tier reads, live and cached against the file's identity), turned into what a bot holds
// (`personReadRules`), and what can't be held said to the person once (the engine's notices).
import { createHash } from "node:crypto";
import { liveSdkSettings } from "../sdk-files";
import { sdkHomeFor } from "../agent/paths";
import { personReadRules, type PersonReadRules, type PersonReadUnmapped } from "./person-reads";

export interface LivePersonReadsOptions {
  mossHome: string;
  userHome: string;
  /** The managed policy's deny rules; MOSS has none of its own today. */
  managed?: () => readonly string[];
  /** Where a rule that is not held (or held in part) is told to the person: the engine's notice door. Each distinct one
   *  is told once while the daemon runs. */
  tell?: (notice: { kind: string; text: string }) => void;
}

/** The notice kinds already told in this process (a dismissed notice comes back only with a new rule or a restart). */
const told = new Set<string>();

/** Forgets what was told (tests). */
export function forgetToldReadRules(): void { told.clear(); }

/** Tells each rule of `rules` that is not held, or held in part, once. */
export function tellUnheldReadRules(rules: PersonReadRules, tell: NonNullable<LivePersonReadsOptions["tell"]>): void {
  const say = (u: PersonReadUnmapped, kind: "not-held" | "held-in-part"): void => {
    const id = `read-rule.${kind}.${createHash("sha256").update(`${u.rule}\0${u.why}`).digest("hex").slice(0, 16)}`;
    if (told.has(id)) return;
    told.add(id);
    tell({ kind: id, text: u.say });
  };
  for (const u of rules.unmapped) say(u, "not-held");
  for (const u of rules.partial) say(u, "held-in-part");
}

/** A reader of the person's read rules, for a bot-side session to take when it opens: the settings file now (an edit
 *  reaches the next open with no restart; one that doesn't parse keeps the last good version, as every live read does). */
export function livePersonReads(o: LivePersonReadsOptions): () => PersonReadRules {
  let last: { key: string; rules: PersonReadRules } | undefined;
  return () => {
    const deny: unknown = liveSdkSettings(o.mossHome).permissions?.deny;
    const user = Array.isArray(deny) ? deny.filter((r): r is string => typeof r === "string") : [];
    const managed = [...(o.managed?.() ?? [])];
    const key = JSON.stringify([user, managed]);
    if (last?.key !== key) last = { key, rules: personReadRules({ user, managed, userHome: o.userHome, sdkHome: sdkHomeFor(o.mossHome) }) };
    if (o.tell !== undefined) tellUnheldReadRules(last.rules, o.tell);
    return last.rules;
  };
}
