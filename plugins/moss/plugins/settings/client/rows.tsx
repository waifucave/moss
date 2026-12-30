// The rows and controls every Settings page is made of: a label with its control at the end, a switch, a choice, and each
// control's save (busy, or the line that says it wasn't kept).
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui";
import { createContext, useContext, useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { S } from "./strings";
import { unsaved } from "./unsaved";

/** What marks the row a place opened Settings at. */
export const marks = (item: string | undefined, id: string) =>
  ({ "data-item": id, ...(item === id ? { "data-marked": true, "aria-current": true } : {}) }) as const;

/** `stacked`: the control goes on its own line under the label and detail, the row's full width (a list of options too long to sit beside them). */
export function Row({ label, detail, detailMark, help, mark, stacked, wraps, icon, failed, children }: { label: string; /** Why a change wasn't kept, under the name. */ failed?: ReactNode; /** A picture before the words (an app's icon). */ icon?: ReactNode; detail?: string; detailMark?: { [k: `data-${string}`]: true } | { role: "status" }; /** What is useful but not needed to choose: behind the question mark beside the label. */ help?: string; mark?: ReturnType<typeof marks>; stacked?: boolean; /** A choice too long for a narrow window: a list under its label there. */ wraps?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <div className={stacked ? "cl-settings__row cl-settings__row--stacked" : wraps ? "cl-settings__row cl-settings__row--wraps" : "cl-settings__row"} role="group" aria-labelledby={id} {...mark}>
      {icon}
      <div className="cl-settings__text">
        <span className="cl-settings__label" id={id}>
          {label}
          {help && <HelpMark text={help} />}
        </span>
        {detail && <span className="cl-settings__detail" {...detailMark}>{detail}</span>}
        {failed}
      </div>
      <div className="cl-settings__control">{children}</div>
    </div>
  );
}

/** The place of a row that is still to come, so the ones under it don't move when it does. */
export function RowToCome() {
  return <div className="cl-settings__row" data-row-to-come aria-hidden />;
}

/** A page's subheading, with the question mark for what is useful but not needed. */
export function Subhead({ title, help }: { title: string; help?: string }) {
  return (
    <h3 className="cl-settings__subhead">
      {title}
      {help && <HelpMark text={help} />}
    </h3>
  );
}

/** Which controls are saving and which failed to save (SettingsModalProps.saves). */
export const Saves = createContext<{ busy: ReadonlySet<string>; failed: ReadonlySet<string> }>({ busy: new Set(), failed: new Set() });

/** A control's save: while it is under way the control takes no second press; when it failed, one plain line beside it
 *  says so (read out at once) and the control is back on its stored value. */
function useSave(path: string | undefined): { busy: boolean; failed: boolean } {
  const s = useContext(Saves);
  return { busy: path !== undefined && s.busy.has(path), failed: path !== undefined && s.failed.has(path) };
}

export function SaveFailed({ label }: { label: string }) {
  return <span className="cl-settings__save-failed" role="alert">{S.choiceFailed(label)}</span>;
}

export function Toggle({ label, on, onChange, path, disabled }: { disabled?: boolean; label: string; on: boolean; onChange: (on: boolean) => void; path?: string }) {
  const save = useSave(path);
  return (
    <span className="cl-settings__control">
      {save.failed && <SaveFailed label={label} />}
      <button type="button" role="switch" disabled={disabled} aria-checked={on} aria-label={label} aria-busy={save.busy || undefined} className="cl-settings__switch" onClick={() => { if (!save.busy) onChange(!on); }}>
        <span className="cl-settings__knob" />
      </button>
    </span>
  );
}

/** The arrow keys move between the options of a group of buttons; choosing is the press (Enter or Space) on the one focused. */
export function moveAmong(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (all.length === 0 || at < 0) return;
  e.preventDefault();
  all[(at + step + all.length) % all.length]!.focus();
}

/** A choice drawn in the page as buttons (never a native menu: a gated setting goes on the press of the option itself, not on the
 *  pick in a popup, which is not a press in this page). `wrap` lets a long list (the theme plugins) wrap and scroll in the page. */
export function Choice<T extends string>({ label, value, options, labels, onChange, path, wrap, list, disabled, requested }: { label: string; value: T; options: readonly T[]; labels: Record<T, ReactNode>; onChange: (value: T) => void; path?: string; wrap?: boolean; /** One option a line: for long labels, which never wrap mid-choice. */ list?: boolean; disabled?: boolean; requested?: string | undefined }) {
  const save = useSave(path);
  return (
    <span className="cl-settings__control">
      {save.failed && <SaveFailed label={label} />}
      <div className={list ? "cl-settings__segmented cl-settings__segmented--list" : wrap ? "cl-settings__segmented cl-settings__segmented--wrap" : "cl-settings__segmented"} role="radiogroup" aria-label={label} aria-busy={save.busy || undefined} aria-disabled={disabled || undefined} data-requested={requested} onKeyDown={moveAmong}>
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={o === value} data-value={o} disabled={disabled} className="cl-settings__segment" onClick={() => { if (!save.busy && o !== value) onChange(o); }}>
            {labels[o]}
          </button>
        ))}
      </div>
    </span>
  );
}

/** Follow incoming values until someone starts typing. A read back of a save can arrive
 *  after more typing, so only retire the draft that the engine now holds. */
export function useDraft(value: string) {
  const [edit, setEdit] = useState<string>();
  const draft = edit ?? value;
  useEffect(() => { if (edit === value) setEdit(undefined); }, [edit, value]);
  return [draft, setEdit] as const;
}

/** A longer text: Save and Cancel show while there is something to keep; Escape leaves it as it stands. */
export function TextBox({ label, value, placeholder, onSave }: { label: string; value: string; placeholder?: string; onSave: (text: string) => Promise<unknown> }) {
  const [draft, setDraft] = useDraft(value);
  const [state, setState] = useState<"busy" | "failed" | undefined>(undefined);
  const changed = draft !== value;
  return (
    <div className="cl-settings__text-box">
      <textarea
        className="cl-settings__area" {...unsaved(changed)} aria-label={label} value={draft} spellCheck={false} rows={6} {...(placeholder === undefined ? {} : { placeholder })}
        onChange={(e) => setDraft(e.target.value)}
      />
      {changed || state === "failed" ? (
        <span className="cl-settings__control">
          {state === "failed" ? <SaveFailed label={label} /> : null}
          <button type="button" className="cl-settings__button" disabled={state === "busy"} onClick={() => { setDraft(undefined); setState(undefined); }}>{S.cancel}</button>
          <button type="button" className="cl-settings__button" aria-busy={state === "busy" || undefined} onClick={() => {
            if (state === "busy") return;
            setState("busy");
            void onSave(draft).then(() => setState(undefined), () => setState("failed"));
          }}>{S.save}</button>
        </span>
      ) : null}
    </div>
  );
}
