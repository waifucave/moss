// The language the person speaks, as Settings draws its long lists (the same classes, in the page and never a menu of the system's): the one in force,
// and "Change", which opens a search with the choices under it.
import { HelpMark, MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { S } from "./strings";

/** How many show before a search narrows them. */
const SHOWN = 12;

/** One of the host half's `languageChoices`. */
export interface Language { value: string; title: string; now?: true }

export function LanguageRow({ all, value, onPick }: { all: readonly Language[] | undefined; value: string; onPick: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  // In MOSS Code the list hangs from its row, so a press anywhere else puts it away.
  useEffect(() => {
    if (!open) return;
    const press = (e: MouseEvent) => {
      const on = e.target as Element;
      if (list.current?.closest("[data-code-settings]") && !list.current.contains(on) && !on.closest('[data-pick-open][aria-expanded="true"]')) setOpen(false);
    };
    document.addEventListener("mousedown", press);
    return () => document.removeEventListener("mousedown", press);
  }, [open]);
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = (all ?? []).filter((c) => words.every((w) => c.title.toLowerCase().includes(w)));
  const shown = [...found.filter((c) => c.value === value), ...found.filter((c) => c.value !== value)].slice(0, SHOWN);
  return (
    <>
      <div className="cl-settings__row">
        <div className="cl-settings__text"><span className="cl-settings__label">{S.language}<HelpMark text={S.languageDetail} /></span></div>
        <div className="cl-settings__control">
          <span className="cl-settings__value">{all?.find((c) => c.value === value)?.title ?? value}</span>
          <button type="button" className="cl-settings__button" data-pick-open aria-expanded={open} disabled={all === undefined} onClick={() => { setQuery(""); setOpen(!open); }}>{open ? S.languageCancel : S.languageChange}</button>
        </div>
      </div>
      {open && (
        <div className="cl-settings__pick" ref={list} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          <label className="cl-settings__search">
            <MossIcon name="search" size={16} className="cl-settings-icon" />
            <input className="cl-settings__search-input" type="search" autoFocus aria-label={S.languageFind} value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div role="radiogroup" aria-label={S.language} className="cl-settings__pick-list">
            {shown.map((c) => (
              <button key={c.value} type="button" role="radio" aria-checked={c.value === value} data-value={c.value} className="cl-settings__pick-option" onClick={() => { setOpen(false); if (c.value !== value) onPick(c.value); }}>
                <span>{c.title}</span>
                {c.value === value && <MossIcon name="check" size={16} className="cl-settings-icon" />}
              </button>
            ))}
          </div>
          {found.length === 0 ? <p className="cl-settings__note">{S.languageNone}</p> : found.length > shown.length ? <p className="cl-settings__note">{S.languageMore(found.length - shown.length)}</p> : null}
        </div>
      )}
    </>
  );
}
