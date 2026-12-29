// The right-hand panel: ONE area whose every panel is a tab (the row of tabs on top, `PanelTabRow`, handed in), and below it the
// tab in front, or the options page when none is. Each panel is a plugin of its own that fills the `panel` spot keyed by its id
// (session, terminal, diff, files, browser; lane B's catalog), so a third-party plugin can replace any of them. A key no
// installed plugin fills shows the host's own placeholder, which says so.
//
// Every tab stays drawn, the ones behind hidden, so a terminal or a document with unsaved work is not lost on a switch (and the
// close guard finds its frame); the exception is a view marked `onlyFront` (a browser page, whose native view one tab shows).
// The host draws only views that belong in the tab (`belongsIn`): the terminal, the changes and the files only in a coding session.
import { useRef, useState } from "react";
import { IconPlugin } from "./icons";
import { belongsIn } from "./PanelToggles";
import { S } from "./strings";
import type { PanelHostProps } from "./panel-types";

/** The host's placeholder for a panel no installed plugin fills: it says so, and offers to find one (the plugins
 *  page, searched for this spot and key). */
export function PanelEmpty({ id, title, onFindPlugin }: { id: string; title: string; onFindPlugin?: (id: string) => void }) {
  return (
    <div className="cl-panel__empty" data-empty-view={id}>
      <IconPlugin />
      <p className="cl-panel__empty-title">{S.empty(title)}</p>
      <p className="cl-panel__empty-detail">{S.emptyDetail}</p>
      {onFindPlugin && (
        <button type="button" className="cl-panel__empty-action" onClick={() => onFindPlugin(id)}>
          {S.findPlugin}
        </button>
      )}
    </div>
  );
}

export function PanelHost({ kind, views, front, row, options, onFindPlugin, hidden }: PanelHostProps) {
  const shown = views.filter((v) => belongsIn(v, kind));
  // Each view's header row, offered to its contents: a panel that brings its own header (a terminal's list, the changes'
  // base) draws it there; a view with none leaves the row empty, and it is not drawn.
  const [slots, setSlots] = useState<Record<string, HTMLElement | null>>({});
  // One ref callback per view for the host's life: a new one each render would detach and reattach the slot, and
  // each would set state again.
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const slotFor = (id: string) => {
    let ref = refs.current.get(id);
    if (!ref) refs.current.set(id, (ref = (el: HTMLElement | null) => setSlots((s) => (s[id] === el ? s : { ...s, [id]: el }))));
    return ref;
  };
  return (
    <div className={hidden ? undefined : "cl-panel"} role="region" aria-label={S.panel} data-kind={kind} data-count={shown.length} data-front={front ?? "options"}>
      {row}
      {front === null && options}
      {shown.map((view) => {
        const inFront = front !== null && (view.covers ?? [view.id]).includes(front);
        if (view.onlyFront === true && !inFront) return null;
        return (
          <section key={view.id} className="cl-panel__view" data-view={view.id} data-used-last={inFront || undefined} aria-label={view.title} hidden={!inFront}>
            <header className="cl-panel__head">
              <div className="cl-panel__head-main" ref={slotFor(view.id)} />
            </header>
            <div className="cl-panel__body">
              {view.content === undefined ? (
                <PanelEmpty id={view.id} title={view.title} onFindPlugin={onFindPlugin} />
              ) : typeof view.content === "function" ? (
                view.content(slots[view.id] ?? null, inFront)
              ) : (
                view.content
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
