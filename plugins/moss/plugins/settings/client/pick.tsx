// A long list of choices as Settings draws it everywhere (the settings list's own rows, MOSS Voice's page): the one in force, and
// "Change", which opens a search with the choices under it, in the page and never in a menu of the system's.
import { useState, type ReactNode } from "react";
import type { ListedChoice } from "./door";
import { IconCheck, IconSearch } from "./icons";
import { S } from "./strings";

/** How many of a long list's choices show before a search narrows them. */
export const PICK_SHOWN = 12;

export function PickList({ id, title, all, value, none = S.pickNone, find, busy, onPick, children }: {
  id: string; title: string;
  /** Undefined while they are read. */
  all: readonly ListedChoice[] | undefined;
  value: string;
  /** What is said with nothing to choose from. */
  none?: string;
  /** The search field's own words. */
  find?: string;
  busy?: boolean; onPick: (value: string) => void;
  /** The row round the one in force and its button. */
  children: (now: string, change: ReactNode) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const now = value === "" ? all?.find((c) => c.now === true)?.title ?? S.notSet : all === undefined ? "" : all.find((c) => c.value === value)?.title ?? value.slice(value.indexOf("/") + 1);
  // Two models may share a name (a dated one and its newest): then each says its id too.
  const titles = new Map<string, number>();
  for (const c of all ?? []) titles.set(c.title, (titles.get(c.title) ?? 0) + 1);
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = (all ?? []).filter((c) => words.every((w) => c.title.toLowerCase().includes(w)));
  const shown = [...found.filter((c) => c.value === value), ...found.filter((c) => c.value !== value)].slice(0, PICK_SHOWN);
  return (
    <>
      {children(now, (
        <button type="button" className="cl-settings__button" data-pick-open aria-expanded={open} aria-busy={busy || undefined} disabled={all === undefined} onClick={() => { setQuery(""); setOpen(!open); }}>{open ? S.cancel : S.change}</button>
      ))}
      {open ? (
        <div className="cl-settings__pick" data-pick={id} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } }}>
          {(all ?? []).length === 0 ? <p className="cl-settings__note">{none}</p> : (
            <>
              <label className="cl-settings__search">
                <IconSearch />
                <input className="cl-settings__search-input" type="search" autoFocus placeholder={find} aria-label={S.pickFind(title)} value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
              <div role="radiogroup" aria-label={title} className="cl-settings__pick-list">
                {shown.map((c) => (
                  <button key={c.value} type="button" role="radio" aria-checked={c.value === value} data-value={c.value} disabled={c.off !== undefined} className="cl-settings__pick-option" onClick={() => { setOpen(false); if (c.value !== value) onPick(c.value); }}>
                    <span>{c.title}{(titles.get(c.title) ?? 0) > 1 ? <span className="cl-settings__pick-id">{c.value.slice(c.value.indexOf("/") + 1)}</span> : null}{c.off !== undefined || c.detail !== undefined ? <span className="cl-settings__pick-id">{c.off ?? c.detail}</span> : null}</span>
                    {c.value === value ? <IconCheck /> : null}
                  </button>
                ))}
              </div>
              {found.length === 0 ? <p className="cl-settings__note">{S.pickNone}</p> : found.length > shown.length ? <p className="cl-settings__note">{S.pickMore(found.length - shown.length)}</p> : null}
            </>
          )}
        </div>
      ) : null}
    </>
  );
}
