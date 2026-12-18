import { useMemo } from "react";
import type { SceneDoc, SceneNode } from "../shared/doc";
import { S } from "./strings";

export function Tree({ doc, selected, onSelect, onToggle, onRemove }: {
  doc: SceneDoc;
  selected: string | null;
  onSelect(id: string): void;
  onToggle(node: SceneNode): void;
  onRemove(node: SceneNode): void;
}) {
  const children = useMemo(() => {
    const m = new Map<string | null, SceneNode[]>();
    for (const n of doc.nodes) m.set(n.parent, [...(m.get(n.parent) ?? []), n]);
    return m;
  }, [doc]);
  const rows = (parent: string | null, depth: number) =>
    (children.get(parent) ?? []).map((n) => (
      <li key={n.id} role="treeitem" aria-selected={n.id === selected} aria-level={depth + 1}>
        <div className={`moss-scene__row${n.id === selected ? " moss-scene__row--on" : ""}`} style={{ paddingInlineStart: 6 + depth * 14 }}>
          <button type="button" className="moss-scene__name" aria-label={S.select(n.name)} onClick={() => onSelect(n.id)} data-hidden={n.visible ? undefined : ""}>{n.name}</button>
          <button type="button" className="moss-scene__icon" aria-label={n.visible ? S.hide(n.name) : S.show(n.name)} aria-pressed={!n.visible} onClick={() => onToggle(n)}>{n.visible ? "◉" : "○"}</button>
          <button type="button" className="moss-scene__icon" aria-label={`${S.remove} ${n.name}`} onClick={() => onRemove(n)}>×</button>
        </div>
        {children.has(n.id) ? <ul role="group">{rows(n.id, depth + 1)}</ul> : null}
      </li>
    ));
  return <ul role="tree" aria-label={S.tree} className="moss-scene__tree">{rows(null, 0)}</ul>;
}
