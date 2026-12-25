// The Routines page over sample data (invented names): one that waits for the person, one that runs, a paused one, one whose last run failed
// and one of an environment that is off. Nothing here starts or changes anything.
import type { CodeRoutineView, RoutineRunView } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { RoutinesPage } from "../client/RoutinesPage";
import { routineSource } from "../client/routine-source";
import { startSource } from "../client/start";
import { SAMPLE_DOOR } from "./new-session";

const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
export const ROUTINES_NOW = at(23, 15);
const run = (routine: string, day: number, h: number, outcome: RoutineRunView["outcome"], summary: string): RoutineRunView => ({ routine, session: `agent_${routine}_${day}`, startedAt: at(day, h), endedAt: at(day, h, 12), outcome, summary });
const RUNS: RoutineRunView[] = [
  { routine: "r_packages1", session: "agent_now", startedAt: at(23, 9), outcome: "running", passedOver: 1 },
  run("r_packages1", 22, 9, "done", "Updated four packages. Every test passes, and nothing is left."),
  run("r_packages1", 21, 9, "failed", "The run failed (error): two tests of the calendar broke with the new date package."),
  run("r_packages1", 20, 9, "done", "Nothing to update."),
];
const sample = (id: string, name: string, schedule: string, root: string, more: Partial<CodeRoutineView> = {}): CodeRoutineView => ({ id, name, schedule, computer: "Studio", root: `home/Studio/code/${root}`, backend: "moss-code", state: "active", ...more });
export const SAMPLE_ROUTINES: readonly CodeRoutineView[] = [
  sample("r_packages1", "Keep the packages fresh", "0 9 * * *", "web-app", { nextRunAt: at(24, 9), running: "agent_now", needsYou: true, needsYouSince: at(23, 9, 12), last: RUNS[1]! }),
  sample("r_flaky0001", "Find flaky tests", "0 * * * *", "api-server", { level: "ask-risky", madeBy: { session: "agent_tests", title: "Mend the tests" }, nextRunAt: at(23, 16), last: run("r_flaky0001", 23, 14, "failed", "The run failed.") }),
  sample("r_links0001", "Check the links in the docs", "0 8 * * 1", "docs-site", { computer: "Laptop", root: "home/Laptop/code/docs-site", nextRunAt: at(28, 8), last: run("r_links0001", 21, 8, "done", "Every link works.") }),
  sample("r_notes0001", "Write the week's release notes", "30 16 * * 5", "web-app", { state: "paused", last: run("r_notes0001", 18, 16, "done", "Wrote the notes.") }),
  sample("r_backup001", "Copy the photo index", "0 2 * * *", "photos", { computer: "Workshop PC", root: "home/Workshop PC/photos", offline: true, last: run("r_backup001", 21, 2, "done", "Copied.") }),
];

export type RoutinesAt = "page" | "runs" | "menu" | "none" | "new" | "edit";
export function RoutinesSample({ at: is }: { at: RoutinesAt }) {
  const [source] = useState(() => startSource(SAMPLE_DOOR));
  const [calls] = useState(() => routineSource(async (method, p) => (method === "coderoutines.get" ? { routine: SAMPLE_ROUTINES.find((r) => r.id === (p as { id: string }).id), instructions: "Update the packages, run the tests, and say what broke.", runs: RUNS } : {})));
  return <RoutinesPage routines={is === "none" ? [] : SAMPLE_ROUTINES} source={source} calls={calls} now={ROUTINES_NOW} here="Studio" onOpen={() => undefined}
    initial={is === "runs" ? { runs: "Studio/r_packages1" } : is === "menu" ? { menu: "r_links0001" } : is === "new" ? { making: true } : is === "edit" ? { edit: "r_packages1" } : {}} />;
}
