// What can start a routine beside a time, as the engine answers it (`routine.starts`): made from the bundled plugins' own manifests by the engine's own form.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RoutineStart } from "@waifucave/moss-protocol";
import { triggerForm } from "../../../../packages/core/src/routines/trigger-form";

const PLUGINS = join(import.meta.dir, "../../../../plugins/moss/plugins");
/** The plugins that add one, each with what its service is called where it is connected. */
const ADDED = { slack: "Slack", "trigger-page": "", google: "Google", "mac-calendar": "Apple Calendar" };

/** `unconnected`: the plugins whose service isn't connected yet; they come last. */
export function sampleStarts(...unconnected: (keyof typeof ADDED)[]): RoutineStart[] {
  const all = (Object.keys(ADDED) as (keyof typeof ADDED)[]).map((id) => {
    const entry = (JSON.parse(readFileSync(join(PLUGINS, id, "moss.json"), "utf8")) as { contributes: { triggers: [{ type: string; title: string; fields?: Record<string, unknown> }] } }).contributes.triggers[0];
    const { type, title, form } = triggerForm(entry, {});
    return { type, title, form, ...(unconnected.includes(id) ? { connect: { plugin: `moss/${id}`, name: ADDED[id], ...(id === "mac-calendar" ? { card: true as const } : {}) } } : {}) };
  });
  return [...all.filter((s) => s.connect === undefined), { type: "webhook", title: "Web address", form: [] }, ...all.filter((s) => s.connect !== undefined)];
}
