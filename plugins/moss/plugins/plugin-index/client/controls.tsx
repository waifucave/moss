// The Plugins page's own controls: a button that opens a menu under it, and one choice of a few side by side.
import { useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { ChoiceMenu, type MenuSection } from "@waifucave/moss-plugin-sdk/choice-menu";

/** What a menu's button is given: where it opens from, whether it is open, and the press. */
export interface OpenerProps { buttonRef: Ref<HTMLButtonElement>; "aria-haspopup": "menu"; "aria-expanded": boolean; onClick: () => void }

/** A button with its menu hung under its end. */
export function WithMenu({ label, sections, children }: { label: string; sections: MenuSection[]; children: (opener: OpenerProps) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <span className="cl-plugin-index__with-menu">
      {children({ buttonRef: opener, "aria-haspopup": "menu", "aria-expanded": open, onClick: () => setOpen((o) => !o) })}
      {open && (
        <span className="cl-plugin-index__menu">
          <ChoiceMenu label={label} side="end" place="below" sections={sections} opener={opener} onClose={() => setOpen(false)} />
        </span>
      )}
    </span>
  );
}

/** The arrow keys move between a group's buttons; choosing is the press (Enter or Space) on the one focused. */
export function moveAmong(e: KeyboardEvent<HTMLElement>): void {
  const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (all.length === 0 || at < 0) return;
  e.preventDefault();
  all[(at + step + all.length) % all.length]!.focus();
}

/** One of a few, side by side in one filled strip. */
export function Segments<K extends string>({ label, options, on, onPick }: { label: string; options: readonly { id: K; title: string }[]; on: K; onPick: (id: K) => void }) {
  return (
    <div className="cl-plugin-index__segments" role="radiogroup" aria-label={label} onKeyDown={moveAmong}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={o.id === on} className="cl-plugin-index__segment" onClick={() => onPick(o.id)}>{o.title}</button>
      ))}
    </div>
  );
}
