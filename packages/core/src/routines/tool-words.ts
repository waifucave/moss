// What the routine tools of a bot (`tool.ts`) and of a coding session (`agents/bridge/routines.ts`) say alike: the same four names, the same words.
export const ROUTINE_NAME = "A short name.";
/** What a routine is told, whoever makes it. */
export const ROUTINE_TOLD = "What to do when it runs, written to be understood then: how the thing is found or done too, not only what.";
export const ROUTINE_AGAIN = "`every <N><m|h|d>` or a cron of five fields such as `0 8 * * 1-5`";
export const ROUTINE_ID = "Its id, from ListRoutines.";
export const ROUTINE_LEARNS = "When a run struggled, or found out how something is done, put that into its instructions, so that the next one doesn't search again. `paused` stops it and starts it again.";
export const ROUTINE_LIST = "with when each runs next and how it went lately. With `id`, that one whole: what each run is told and its last runs.";
/** Instead of a schedule, for what is over soon. */
export const ROUTINE_NOT_FOR_WAITING = "To wait for a command, a build or a page to change, run a command in the background instead: its end wakes you.";
