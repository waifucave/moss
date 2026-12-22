// Small inputs that change a node: each commits once (the field's own `change`, which a browser fires on Enter, on
// leaving the field and on releasing a slider or closing the colour picker), never on every keystroke or drag step.
import { useEffect, useRef, useState } from "react";

export function Field({ label, value, type = "text", onCommit, min, max, step, className }: {
  label: string;
  value: string;
  type?: "text" | "number" | "color" | "range";
  onCommit(value: string): void;
  min?: number;
  max?: number;
  step?: number | "any";
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const on = () => commit.current(el.value);
    el.addEventListener("change", on);
    return () => el.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    if (ref.current !== null && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return <input ref={ref} className={className} type={type} aria-label={label} defaultValue={value} {...(min !== undefined ? { min } : {})} {...(max !== undefined ? { max } : {})} {...(step !== undefined ? { step } : {})} />;
}

/** Three numbers (X, Y, Z) that commit together when one changes. */
export function VecField({ label, axes, value, step = "any", min, onCommit }: {
  label: string;
  axes: readonly [string, string, string];
  value: readonly [number, number, number];
  step?: number | "any";
  min?: number;
  onCommit(next: [number, number, number]): void;
}) {
  const [draft, setDraft] = useState<[string, string, string]>(() => value.map(String) as [string, string, string]);
  const key = value.join(",");
  useEffect(() => setDraft(value.map(String) as [string, string, string]), [key]);
  return (
    <div className="moss-scene__vec" role="group" aria-label={label}>
      <span className="moss-scene__label">{label}</span>
      {axes.map((axis, i) => (
        <Field
          key={axis}
          label={`${label} ${axis}`}
          type="number"
          value={draft[i]!}
          step={step}
          {...(min !== undefined ? { min } : {})}
          onCommit={(v) => {
            const n = Number(v);
            if (!Number.isFinite(n) || v.trim() === "") return setDraft(value.map(String) as [string, string, string]);
            if (n === value[i]) return;
            const next: [number, number, number] = [value[0], value[1], value[2]];
            next[i] = n;
            onCommit(next);
          }}
        />
      ))}
    </div>
  );
}
