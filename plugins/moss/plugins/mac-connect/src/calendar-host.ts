// Calendar's host half (moss/mac-calendar, spec §7): the trigger of a routine that runs before an appointment. It reads by the part's own
// tools alone. It stands beside MOSS Connect's other TypeScript, as the parts' servers' code does.
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   calendar              the handler of the `triggers` entry: `check` (one look, while the routine is made), `arm`, `disarm`
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { keptInFile, type ReadTool } from "@waifucave/moss-plugin-sdk/message-watch";
import { calendarNotices, CalendarWatch } from "./calendar-watch";

let watch: CalendarWatch | undefined;
const after = (ms: number, fn: () => void): (() => void) => { const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(t); };

export function start(api: Pick<HostPluginApi, "routines" | "storage" | "tools">): void {
  const read: ReadTool = (tool, input) => api.tools!.read!("calendar", tool, input), now = (): number => Date.now();
  watch = new CalendarWatch({
    read, now, after, notices: (changed) => calendarNotices({ read, now, after }, changed),
    fire: (routine, text) => api.routines.fire(routine, "calendar", text),
    kept: keptInFile(api.storage.dataFolder, "appointments.json"),
    log: (line) => console.log(line),
  });
}
export function stop(): void { watch?.close(); watch = undefined; }

const on = (): CalendarWatch => { if (watch === undefined) throw new Error("the Calendar trigger isn't started yet"); return watch; };
export const calendar = {
  check: (args: { fields: Record<string, unknown> }) => on().check(args.fields),
  arm: (args: { routine: string; fields: Record<string, unknown> }) => on().arm(args.routine, args.fields),
  disarm: (args: { routine: string }) => on().disarm(args.routine),
};
