// Going on from an answer in a new session: where it works. The session itself stays as it is, whichever is chosen.
import { useEffect, useRef, type KeyboardEvent } from "react";
import { MossIcon, useDims } from "@waifucave/moss-plugin-sdk/ui";
import { S } from "./strings";

export type BranchPlace = "folder" | "worktree";

export function BranchDialog({ places, going, note, onGo, onClose }: { places: readonly BranchPlace[]; going?: BranchPlace; note?: string; onGo: (place: BranchPlace) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDims();
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.querySelector<HTMLElement>("button")?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    if (e.key !== "Tab" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    // The focus stays among its buttons.
    e.preventDefault();
    const all = [...(box.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    const by = e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1;
    all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus();
  };
  return (
    <div className="cl-confirm" data-branch-dialog="" onKeyDown={onKeyDown} onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="cl-confirm__box cl-branch" role="dialog" aria-modal="true" aria-labelledby="cl-branch-title">
        <p className="cl-confirm__text" id="cl-branch-title">{S.branchTitle}</p>
        {places.map((place) => (
          <button key={place} type="button" className="cl-branch__place" data-place={place} aria-busy={going === place || undefined} disabled={going !== undefined} onClick={() => onGo(place)}>
            <MossIcon name={place === "folder" ? "folder" : "worktree"} size={18} />
            <span><span>{S.branchPlaces[place].name}</span><span className="cl-branch__about">{S.branchPlaces[place].about}</span></span>
          </button>
        ))}
        {note !== undefined && <p className="cl-side__note" role="status">{note}</p>}
        <div className="cl-confirm__actions"><button type="button" className="cl-confirm__button" onClick={onClose}>{S.cancel}</button></div>
      </div>
    </div>
  );
}
