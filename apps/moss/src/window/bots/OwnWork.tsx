import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
// A bot's page, "On its own" (the owner, 2026-12-24): whether it starts things by itself, and what it did over the last 30 days (`bot.looks`): the looks
// that found nothing are one quiet line between, opened by a press. The phones have the same (`OwnWork.swift`, `OwnWork.kt`), and the same rows in their tests.
import { useEffect, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui/help-mark";
import { bridge } from "../bridge";
import { Pending, Waiting } from "../settings/card";
import type { BotEdit, BotLookRow, BotRecordRow } from "../../shared/view";

const LOOK_WORDS: Record<BotLookRow["outcome"], string> = { get running() { return windowText("moss.bots.look_words.running"); }, get nothing() { return windowText("moss.bots.look_words.nothing"); }, did: "", get stopped() { return windowText("moss.bots.look_words.stopped"); }, get failed() { return windowText("moss.bots.look_words.failed"); } };

/** A line of the list: one look, or the ones that found nothing between two of those. */
export type LookLine = { look: BotLookRow } | { quiet: BotLookRow[]; words: string };

/** What it did, the newest first. Looks that came to nothing (nothing found, stopped at the limit, not finished) are folded; one that goes on, or the very last
 *  one when it was stopped or didn't finish, stands by itself at the top. */
export function lookLines(looks: readonly BotLookRow[]): LookLine[] {
  const says = (l: BotLookRow): boolean => l.outcome === "did" || l.said !== undefined;
  const acted = looks.some(says), out: LookLine[] = [];
  looks.forEach((l, i) => {
    if (says(l) || l.outcome === "running" || (i === 0 && l.outcome !== "nothing")) { out.push({ look: l }); return; }
    const last = out.at(-1);
    if (last !== undefined && "quiet" in last) last.quiet.push(l); else out.push({ quiet: [l], words: "" });
  });
  for (const l of out) if ("quiet" in l) l.words = windowText(acted ? "moss.bots.quietAgain" : "moss.bots.quietChecks", { count: l.quiet.length });
  return out;
}

const DAY = 86_400_000;
const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();
const clock = (at: number): string => new Date(at).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" });
/** When it was, the same everywhere: "Today 4:26 PM", "Wed", "Dec 18". */
export function lookDay(at: number, now = Date.now()): string {
  if (sameDay(at, now)) return windowText("moss.bots.find.today", { hour: clock(at) });
  return now - at < 6 * DAY ? new Date(at).toLocaleDateString(windowLanguage(), { weekday: "short" }) : new Date(at).toLocaleDateString(windowLanguage(), { month: "short", day: "numeric" });
}
/** "Next look around 6 PM", by the nearest hour. */
export function nextLookLine(at: number, now = Date.now()): string {
  const hour = Math.round(at / 3_600_000) * 3_600_000, day = sameDay(hour, now) ? "" : sameDay(hour, now + DAY) ? windowText("moss.bots.tomorrow") : `${new Date(hour).toLocaleDateString(windowLanguage(), { weekday: "short" })} `;
  return windowText("moss.bots.nextCheck", { day, time: new Date(hour).toLocaleTimeString(windowLanguage(), { hour: "numeric" }) });
}

function Look(props: { look: BotLookRow }) {
  const l = props.look, end = LOOK_WORDS[l.outcome];
  const under = l.said !== undefined ? windowText("moss.bots.dynamic.wrote", { message: l.said }) : l.outcome === "did" ? windowText("moss.bots.dynamic.silentDone") : l.found !== undefined ? end : undefined;
  return (
    <li className="ma2-look" data-look={l.outcome}>
      <span className="muted small">{lookDay(l.at)}</span>
      <span className={l.found === undefined ? "muted" : undefined}>{l.found ?? end}</span>
      {under !== undefined ? <span className="muted small ma2-look__said">{under}</span> : null}
    </li>
  );
}

/** So many lines are shown at first. */
const LINES = 10;

/** Whether it starts things by itself, and what it did. */
export function OwnWork(props: { rec: BotRecordRow; edit: (patch: BotEdit, said: string) => Promise<boolean>; setLan: (on: boolean) => void }) {
  const { rec, edit } = props;
  const [all, setAll] = useState(false);
  /** The folds that are open, by their oldest look (a new one may join at the front). */
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const fold = (at: number): void => setOpen((was) => { const now = new Set(was); if (!now.delete(at)) now.add(at); return now; });
  const [seen, setSeen] = useState<{ looks: BotLookRow[]; next?: number } | "waiting" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = (): void => { void (bridge().botLooks?.(rec.id) ?? Promise.resolve({ waiting: true as const })).then((r) => { if (live) setSeen("waiting" in r ? "waiting" : r); }); };
    read();
    // (A look runs for minutes: while the page is open its list follows.)
    const again = setInterval(read, 10_000);
    return () => { live = false; clearInterval(again); };
  }, [rec]);
  const lines = seen === undefined || seen === "waiting" ? [] : lookLines(seen.looks);
  return (
    <>
      <section className="settings-section" data-settings="own-work">
        <div className="ma2-row">
          <span className="ma2-row__label">{windowText("moss.bots.startsThingsByItself")}</span>
          <label className="ma2-switch">
            <input
              type="checkbox" role="switch" data-own-work checked={rec.ownWork !== false} aria-label={windowText("moss.bots.named.startsTasks", { name: rec.name })}
              onChange={(e) => void edit({ ownWork: e.target.checked }, e.target.checked ? windowText("moss.bots.dynamic.proactive", { name: rec.name }) : windowText("moss.bots.dynamic.passive", { name: rec.name }))}
            />
            <span aria-hidden="true" />
          </label>
        </div>
        {rec.lan !== undefined ? (
          <div className="ma2-row">
            <span className="ma2-row__label">{windowText("moss.bots.localNetwork")}<HelpMark text={windowText("moss.bots.localNetworkHelp")} /></span>
            <label className="ma2-switch">
              <input type="checkbox" role="switch" data-bot-lan checked={rec.lan} aria-label={windowText("moss.bots.named.localNetwork", { name: rec.name })} onChange={(e) => props.setLan(e.target.checked)} />
              <span aria-hidden="true" />
            </label>
          </div>
        ) : null}
      </section>
      <section className="settings-section" data-settings="looks" aria-label={windowText("moss.bots.whatItDid")}>
        <p className="ma2-looks__title">{windowText("moss.bots.whatItDid")}</p>
        {seen === undefined ? <Pending /> : seen === "waiting" ? <Waiting what={windowText("moss.bots.dynamic.own")} /> : (
          <>
            {seen.next !== undefined && rec.ownWork !== false ? <p className="muted small ma2-looks__next" data-next-look>{nextLookLine(seen.next)}</p> : null}
            {lines.length === 0 ? <p className="muted small" data-looks-empty>{rec.name} {windowText("moss.bots.hasnTDoneAnythingByItselfYet")}</p> : (
              <ul className="ma2-memory" data-looks>
                {(all ? lines : lines.slice(0, LINES)).map((l) => "look" in l ? <Look key={l.look.at} look={l.look} /> : (
                  <li key={l.quiet[0]!.at} data-quiet-looks={l.quiet.length}>
                    <button type="button" className="ma2-looks__quiet muted small" aria-expanded={open.has(l.quiet.at(-1)!.at)} onClick={() => fold(l.quiet.at(-1)!.at)}>{l.words}<MossIcon name="chevron-right" size={12} /></button>
                    {open.has(l.quiet.at(-1)!.at) ? <ul className="ma2-memory">{l.quiet.map((q) => <Look key={q.at} look={q} />)}</ul> : null}
                  </li>
                ))}
              </ul>
            )}
            {!all && lines.length > LINES ? <button type="button" className="text-button ma2-looks__all" data-all-looks onClick={() => setAll(true)}>{windowText("moss.bots.showAll")}</button> : null}
          </>
        )}
      </section>
    </>
  );
}
