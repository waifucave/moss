// How a routine's run ended, as a model reads it: the words every other end of work has. `skipped` and `missed` are runs that never were.
import type { RoutineRunView } from "@waifucave/moss-protocol";

export const outcomeWord = (outcome: RoutineRunView["outcome"]): string => (outcome === "done" ? "completed" : outcome);
