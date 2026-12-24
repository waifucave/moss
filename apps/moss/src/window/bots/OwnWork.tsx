// A bot's page, "On its own" (the owner, 2026-12-24): whether it starts things by itself, and its looks for something to do over the last 30 days with what came
// of them (`bot.looks`).
import { useEffect, useState } from "react";
import { bridge, shortTime } from "../bridge";
import { Pending, Waiting } from "../settings/card";
import type { BotEdit, BotLookRow, BotRecordRow } from "../../shared/view";

const LOOK_WORDS: Record<BotLookRow["outcome"], string> = { running: "Looking now", nothing: "Nothing to do", did: "", stopped: "Stopped at its limit", failed: "Didn't finish" };

/** Whether it starts things by itself, and its last looks with what came of them. */
export function OwnWork(props: { rec: BotRecordRow; edit: (patch: BotEdit, said: string) => Promise<boolean> }) {
  const { rec, edit } = props;
  const [all, setAll] = useState(false);
  const [seen, setSeen] = useState<{ looks: BotLookRow[]; next?: number } | "waiting" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    const read = (): void => { void (bridge().botLooks?.(rec.id) ?? Promise.resolve({ waiting: true as const })).then((r) => { if (live) setSeen("waiting" in r ? "waiting" : r); }); };
    read();
    // (A look runs for minutes: while the page is open its list follows.)
    const again = setInterval(read, 10_000);
    return () => { live = false; clearInterval(again); };
  }, [rec]);
  return (
    <>
      <section className="settings-section" data-settings="own-work">
        <div className="ma2-row">
          <span className="ma2-row__label">Starts things by itself</span>
          <label className="ma2-switch">
            <input
              type="checkbox" role="switch" data-own-work checked={rec.ownWork !== false} aria-label={`${rec.name} starts things by itself`}
              onChange={(e) => void edit({ ownWork: e.target.checked }, e.target.checked ? `${rec.name} starts things by itself.` : `${rec.name} waits for you to write.`)}
            />
            <span aria-hidden="true" />
          </label>
        </div>
      </section>
      <section className="settings-section" data-settings="looks" aria-label="Last looks">
        <p className="muted small ma2-looks__title">Last looks</p>
        {seen === undefined ? <Pending /> : seen === "waiting" ? <Waiting what="last looks" />
          : seen.looks.length === 0 ? <p className="muted small" data-looks-empty>{rec.name} hasn't looked for anything yet.</p> : (
            <ul className="ma2-memory" data-looks>
              {(all ? seen.looks : seen.looks.slice(0, 10)).map((l) => (
                <li key={l.at} className="ma2-look" data-look={l.outcome}>
                  <span className="muted small">{shortTime(l.at)}</span>
                  <span className={l.found === undefined ? "muted" : undefined}>{l.found ?? LOOK_WORDS[l.outcome]}{l.found !== undefined && LOOK_WORDS[l.outcome] !== "" ? <span className="muted"> · {LOOK_WORDS[l.outcome]}</span> : null}</span>
                  {l.outcome === "did" ? <span className="muted small ma2-look__said">{l.said === undefined ? "Done, without a message to you" : `Wrote: ${l.said}`}</span> : null}
                </li>
              ))}
            </ul>
          )}
        {seen !== undefined && seen !== "waiting" && !all && seen.looks.length > 10 ? <button type="button" className="text-button ma2-looks__all" data-all-looks onClick={() => setAll(true)}>Show all {seen.looks.length}</button> : null}
      </section>
    </>
  );
}
