// The picture of the page the person points in: the part under the pointer is outlined and named, a press chooses it, a drag marks
// an area. By the keyboard: the arrows go from part to part, Return chooses, Escape lets go.
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { areaOf, DRAG, nameOf, partAt, type Area, type PageReading } from "./point";
import { S } from "./strings";

export interface PointLayerProps {
  picture: string;
  page: PageReading;
  onPart: (index: number) => void;
  onArea: (area: Area) => void;
  onCancel: () => void;
}

export function PointLayer({ picture, page, onPart, onArea, onCancel }: PointLayerProps) {
  const layer = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | undefined>(undefined);
  /** Where the button went down, while it is down. */
  const start = useRef<{ x: number; y: number } | undefined>(undefined);
  const [area, setArea] = useState<Area | undefined>(undefined);
  useEffect(() => { layer.current?.focus(); }, []);

  const at = (e: PointerEvent): { x: number; y: number } => {
    const r = layer.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / (r.width || page.width)) * page.width, y: ((e.clientY - r.top) / (r.height || page.height)) * page.height };
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    layer.current?.focus();
    layer.current?.setPointerCapture?.(e.pointerId);
    start.current = at(e);
  };
  const move = (e: PointerEvent) => {
    const p = at(e), from = start.current;
    if (from !== undefined && (area !== undefined || Math.hypot(p.x - from.x, p.y - from.y) >= DRAG)) setArea(areaOf(from, p, page));
    else setOver(partAt(page.parts, p.x, p.y));
  };
  const up = (e: PointerEvent) => {
    const from = start.current;
    if (from === undefined) return;
    const p = at(e), dragged = Math.hypot(p.x - from.x, p.y - from.y) >= DRAG;
    start.current = undefined;
    setArea(undefined);
    if (dragged) {
      const marked = areaOf(from, p, page);
      if (marked.width >= DRAG && marked.height >= DRAG) onArea(marked);
      return;
    }
    const part = partAt(page.parts, p.x, p.y);
    if (part !== undefined) onPart(part);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") onCancel();
    else if (e.key === "Enter" && over !== undefined) onPart(over);
    else if (page.parts.length > 0 && (e.key === "ArrowDown" || e.key === "ArrowRight")) setOver((n) => (n === undefined ? 0 : (n + 1) % page.parts.length));
    else if (page.parts.length > 0 && (e.key === "ArrowUp" || e.key === "ArrowLeft")) setOver((n) => (n === undefined ? 0 : (n + page.parts.length - 1) % page.parts.length));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const part = over === undefined || area !== undefined ? undefined : page.parts[over];
  const box = area ?? part;
  const place = box && ({ left: `${(box.x / page.width) * 100}%`, top: `${(box.y / page.height) * 100}%`, width: `${(box.width / page.width) * 100}%`, height: `${(box.height / page.height) * 100}%` } satisfies CSSProperties);
  return (
    <div ref={layer} className="cl-browser__point" role="application" tabIndex={0} aria-label={S.point.choose}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start.current = undefined; setArea(undefined); }} onPointerLeave={() => start.current === undefined && setOver(undefined)} onKeyDown={key}>
      <img className="cl-browser__still-picture" src={picture} alt="" draggable={false} />
      {place && <div className="cl-browser__point-box" style={place} />}
      {/* The part's name stands on its upper edge; at the top of the page, under it. */}
      {part && <span className="cl-browser__point-name" style={{ left: place!.left, top: part.y >= 30 ? `calc(${place!.top} - 26px)` : `calc(${((part.y + part.height) / page.height) * 100}% + 4px)` }}>{nameOf(part)}</span>}
      {/* Over the picture, not a line above it: a line would change the page's room, and the page with it. */}
      {over === undefined && area === undefined && <span className="cl-browser__point-hint" aria-hidden="true">{S.point.choose}</span>}
      <span className="cl-browser__point-said" role="status">{part ? nameOf(part) : ""}</span>
    </div>
  );
}
