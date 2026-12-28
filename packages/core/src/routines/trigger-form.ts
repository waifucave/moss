// The form a person changes a plugin's trigger in (`routine.get`): made from the fields its manifest describes, so any plugin's trigger has one. The names are
// each field's `title`; the `description` is written for the bots. Text alone: a field of another kind stays as the file has it.
// One that is one value or nothing (`enum` with a single one) says so with `only`, and is a switch.
import type { RoutineTriggerForm } from "@waifucave/moss-protocol";
import { namesOf } from "./file";

const said = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : undefined);

export function triggerForm(t: { type: string; title: unknown; fields?: Record<string, unknown> }, values: Record<string, unknown>, /** How it works now, in the plugin's words. */ note?: string): RoutineTriggerForm {
  const title = typeof t.title === "string" ? t.title : (t.title as { en?: unknown } | undefined)?.en, must = Array.isArray(t.fields?.["required"]) ? t.fields!["required"] as unknown[] : [];
  const form = Object.entries((t.fields?.["properties"] ?? {}) as Record<string, { type?: unknown; title?: unknown; examples?: unknown; maxLength?: unknown; enum?: unknown } | undefined>)
    .filter(([key, f]) => f?.type === "string" && key.length <= 64 && (values[key] === undefined || typeof values[key] === "string")).slice(0, 16)
    .map(([key, f]) => {
      const example = said(Array.isArray(f!.examples) ? f!.examples[0] : undefined, 200);
      // One value or nothing (`enum` with that one): a switch.
      const only = Array.isArray(f!.enum) && f!.enum.length === 1 ? f!.enum[0] as unknown : undefined;
      return { key, title: said(f!.title, 200) ?? key, ...(must.includes(key) ? { required: true as const } : {}), ...(example === undefined ? {} : { example }), ...(typeof f!.maxLength === "number" && f!.maxLength > 0 ? { max: Math.min(Math.floor(f!.maxLength), 4096) } : {}), ...(typeof only === "string" && only !== "" && only.length <= 200 ? { only } : {}) };
    });
  const names = namesOf(values), called = form.flatMap(({ key }) => (typeof values[key] === "string" && Object.hasOwn(names, values[key] as string) ? [[key, names[values[key] as string]!]] : []));
  return { type: t.type, title: said(title, 200) ?? t.type, form, ...(note === undefined ? {} : { note }), ...(called.length === 0 ? {} : { names: Object.fromEntries(called) as Record<string, string> }), fields: Object.fromEntries(form.flatMap(({ key }) => (typeof values[key] === "string" ? [[key, (values[key] as string).slice(0, 4096)]] : []))) };
}
