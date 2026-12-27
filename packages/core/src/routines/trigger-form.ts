// The form a person changes a plugin's trigger in (`routine.get`): made from the fields its manifest describes, so any plugin's trigger has one. The names are
// each field's `title`; the `description` is written for the bots. Text alone: a field of another kind stays as the file has it.
import type { RoutineTriggerForm } from "@waifucave/moss-protocol";

const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : undefined);

export function triggerForm(t: { type: string; title: unknown; fields?: Record<string, unknown> }, values: Record<string, unknown>): RoutineTriggerForm {
  const title = typeof t.title === "string" ? t.title : (t.title as { en?: unknown } | undefined)?.en, must = Array.isArray(t.fields?.["required"]) ? t.fields!["required"] as unknown[] : [];
  const form = Object.entries((t.fields?.["properties"] ?? {}) as Record<string, { type?: unknown; title?: unknown; examples?: unknown; maxLength?: unknown } | undefined>)
    .filter(([key, f]) => f?.type === "string" && key.length <= 64 && (values[key] === undefined || typeof values[key] === "string")).slice(0, 16)
    .map(([key, f]) => {
      const example = text(Array.isArray(f!.examples) ? f!.examples[0] : undefined, 200);
      return { key, title: text(f!.title, 200) ?? key, ...(must.includes(key) ? { required: true as const } : {}), ...(example === undefined ? {} : { example }), ...(typeof f!.maxLength === "number" && f!.maxLength > 0 ? { max: Math.min(Math.floor(f!.maxLength), 4096) } : {}) };
    });
  return { type: t.type, title: text(title, 200) ?? t.type, form, fields: Object.fromEntries(form.flatMap(({ key }) => (typeof values[key] === "string" ? [[key, (values[key] as string).slice(0, 4096)]] : []))) };
}
