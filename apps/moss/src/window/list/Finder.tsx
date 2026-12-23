// The search the strip's magnifier opens: a field, and under it every bot by name with its last line and time, those that match once
// something is typed (a name, or what was said last). The arrow keys choose, Return opens.
import { useState, type KeyboardEvent } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { Face } from "../faces/Face";
import { shortTime } from "../bridge";
import { Beside } from "./Beside";
import { Doing } from "./BotItem";
import type { BotRow } from "../../shared/view";

export function Finder(props: { bots: BotRow[]; waiting: ReadonlySet<string>; empty: string; opener: () => HTMLElement | null; onOpen: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const q = query.trim().toLowerCase();
  const hits = props.bots.filter((b) => q === "" || b.name.toLowerCase().includes(q) || (b.last?.text.toLowerCase().includes(q) ?? false));
  const on = Math.min(at, hits.length - 1);
  const go = (to: number): void => {
    setAt(to);
    document.getElementById(`find-${hits[to]!.id}`)?.scrollIntoView?.({ block: "nearest" });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || hits.length === 0) return;
    if (e.key === "ArrowDown") { e.preventDefault(); go((on + 1) % hits.length); }
    else if (e.key === "ArrowUp") { e.preventDefault(); go((on - 1 + hits.length) % hits.length); }
    else if (e.key === "Enter") { e.preventDefault(); props.onOpen(hits[on]!.id); }
  };
  return (
    <Beside label="Search bots" from="bottom" className="finder" opener={props.opener} onClose={props.onClose}>
      <label className="search">
        <MossIcon name="search" size={15} />
        <input type="search" autoFocus placeholder="Search" value={query} onChange={(e) => { setQuery(e.target.value); setAt(0); }} onKeyDown={onKey}
          role="combobox" aria-label="Search bots" aria-expanded="true" aria-controls="find-list" aria-activedescendant={hits.length > 0 ? `find-${hits[on]!.id}` : undefined} />
      </label>
      <ul className="finder__list" role="listbox" id="find-list" aria-label="Bots">
        {hits.map((b, i) => (
          <li key={b.id} id={`find-${b.id}`} role="option" aria-selected={i === on} className={`find${i === on ? " is-on" : ""}${b.unread ? " is-unread" : ""}`} data-find={b.id}
            onPointerMove={() => { if (i !== on) setAt(i); }} onClick={() => props.onOpen(b.id)}>
            <Face name={b.name} {...(b.face !== undefined ? { face: b.face } : {})} mood={b.mood} size={36} surface="page" />
            <span className="row__text">
              <span className="row__head">
                <span className="row__name">{b.name}</span>
                {b.last !== undefined ? <span className="row__time">{shortTime(b.last.at)}</span> : null}
              </span>
              <span className="row__line">
                <Doing bot={b} waiting={props.waiting.has(b.id)} />
                {b.last !== undefined ? <span className="row__last">{`${b.last.from === "user" ? "You: " : ""}${b.last.text}`}</span> : null}
              </span>
            </span>
            {b.unread ? <span className="row__unread" role="img" aria-label="Unread" /> : null}
          </li>
        ))}
      </ul>
      {hits.length === 0 ? <p className="list__empty" role="status">{q === "" ? props.empty : "No bot matches."}</p> : null}
    </Beside>
  );
}
