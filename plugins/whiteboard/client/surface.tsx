import { createElement, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { MossIcon, openChannel, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { readFromPage, writeFromPage } from "../../creative/client/large";
import { align, alignments, board, bounds, center, colors, emptyBoard, family, group, make, move, overlap, remove, stroke, uid, type Board, type Box, type Item, type Kind, type Point } from "../shared/board";
import { drawings, paints, svg } from "../shared/drawing";
import { base, bytesOf, CHANNEL, extension, picture } from "../shared/files";
import { L } from "../locales/words";
import { usePage, type Props } from "./page";

const format = { ext: "whiteboard", get title() { return L.whiteboard; }, get untitled() { return L.untitled; }, empty: emptyBoard, parse: board };
const tools = { choose: "pointer", pan: "hand", note: "note", rect: "square", ellipse: "ellipse", diamond: "shape-diamond", arrow: "arrow-up-right", pen: "pencil", text: "type", image: "image", frame: "frame" } as const;
type Tool = keyof typeof tools;
const shortcuts: Record<string, Tool> = { v: "choose", h: "pan", n: "note", r: "rect", o: "ellipse", d: "diamond", a: "arrow", p: "pen", t: "text", f: "frame" };
const size = (a: Point, b: Point) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
const idAt = (e: EventTarget) => (e as Element).closest?.("[data-object]")?.getAttribute("data-object") ?? undefined;
const zoom = (z: number) => Math.max(Number.EPSILON, Math.min(8, z));
interface Camera extends Point { z: number }
/** Reserve the file strip and the drawing tools. A narrow panel has its zoom controls above the tools. */
export function fittedCamera(items: Item[], width: number, height: number): Camera {
  const top = 62, bottom = width <= 670 ? 130 : 78;
  const box = bounds(items, 28);
  const z = items.length ? Math.min(1, width / box.w, Math.max(1, height - top - bottom) / box.h) : 1;
  return { z, x: width / 2 - center(box).x * z, y: (height + top - bottom) / 2 - center(box).y * z };
}
interface Drag { start: Point; base: Board; kind: "move" | "pan" | "box" | "size" | "draw" | "make"; ids: string[]; points: Point[]; adding?: Item; camera: Camera }

function Button({ icon, label, on, act, hint }: { icon: MossIconName; label: string; on?: boolean; act(): void; hint?: string }) {
  return <button type="button" aria-label={label} title={hint ? label + " (" + hint + ")" : label} aria-pressed={on} onClick={act}><MossIcon name={icon} size={18} /></button>;
}

export function BoardEditor(props: Props) {
  const page = usePage(format, props);
  const surface = useRef<SVGSVGElement>(null);
  const [tool, setTool] = useState<Tool>("choose");
  const [selected, select] = useState<string[]>([]);
  const [from, setFrom] = useState<string>();
  const [editing, edit] = useState<string>();
  const [showHelp, help] = useState(false);
  const [camera, view] = useState<Camera>({ x: 0, y: 0, z: 1 });
  const drag = useRef<Drag | undefined>(undefined);
  const [preview, show] = useState<Board>();
  const [band, marquee] = useState<Box>();
  const space = useRef(false);
  const b = preview ?? page.value;
  const live = useRef(page.value);
  const manual = useRef(false);
  live.current = page.value;
  const items = b.items.filter(i => selected.includes(i.id));
  const one = items.length === 1 ? items[0] : undefined;
  const editingItem = b.items.find(i => i.id === editing);
  const arrow = b.arrows.find(i => selected.includes(i.id));
  const root = () => surface.current!.getBoundingClientRect();
  const focus = () => surface.current?.focus({ preventScroll: true });
  function fit() {
    manual.current = false;
    const r = root();
    if (!r.width || !r.height) return;
    view(fittedCamera(live.current.items, r.width, r.height));
  }
  useLayoutEffect(() => {
    drag.current = undefined; show(undefined); edit(undefined); select([]); setFrom(undefined);
    // An open starts a new history. An agent's undoable edit keeps the person's chosen view.
    if (!page.past.length || !manual.current) fit();
    const observer = new ResizeObserver(() => { if (!manual.current && !drag.current) fit(); });
    observer.observe(surface.current!);
    return () => observer.disconnect();
  }, [page.fit]);
  const at = (p: Point, c = camera) => ({ x: (p.x - c.x) / c.z, y: (p.y - c.y) / c.z });
  const screen = (e: { clientX: number; clientY: number }) => ({ x: e.clientX - root().left, y: e.clientY - root().top });
  const middle = () => ({ x: root().width / 2, y: root().height / 2 });
  function scale(factor: number, anchor = middle()) {
    manual.current = true;
    view(c => {
      const z = zoom(c.z * factor), world = at(anchor, c);
      return { x: anchor.x - world.x * z, y: anchor.y - world.y * z, z };
    });
  }
  useEffect(() => {
    const el = surface.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      manual.current = true;
      if (e.ctrlKey || e.metaKey) scale(Math.exp(-e.deltaY * .01), screen(e));
      else view(c => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const setLabel = (id: string, value: string) => {
    if (b.items.some(i => i.id === id && (i.text ?? "") !== value)) page.commit({ ...b, items: b.items.map(i => i.id === id ? { ...i, text: value } : i) });
    edit(undefined);
    focus();
  };
  const begin = (item: Item) => {
    if (item.kind !== "image" && item.kind !== "pen") { select([item.id]); edit(item.id); }
  };
  const add = (i: Item) => {
    page.commit({ ...live.current, items: [...live.current.items, i] });
    select([i.id]); setTool("choose");
    if (i.kind === "text" || i.kind === "note" || i.kind === "frame") begin(i);
  };
  const insertPicture = async () => {
    const files = page.files();
    if (!files.pickOpen) throw new Error(L.picker);
    const chosen = await files.pickOpen({ filters: [{ name: L.image, extensions: ["png", "jpg", "jpeg"] }] });
    if ("cancelled" in chosen || !chosen.grants[0]) return;
    const image = picture(await readFromPage(files, chosen.grants[0].token));
    const img = new Image();
    img.src = image;
    await img.decode();
    const ratio = Math.min(320 / img.width, 260 / img.height, 1), w = img.width * ratio, h = img.height * ratio;
    const p = at(middle());
    add({ ...make("image", p), x: p.x - w / 2, y: p.y - h / 2, image, w, h });
  };
  const choose = (t: Tool) => {
    focus(); help(false); setFrom(undefined);
    if (t === "image") { void insertPicture().catch(page.fail); return; }
    setTool(t);
    if (t !== "choose") select([]);
  };
  function connect(id: string) {
    if (!b.items.some(i => i.id === id)) return;
    if (!from) { setFrom(id); select([id]); return; }
    if (from === id) return;
    const line = { id: uid(), from, to: id };
    page.commit({ ...b, arrows: [...b.arrows, line] });
    select([line.id]); setFrom(undefined); setTool("choose");
  }
  const pick = (id: string, many: boolean) => {
    const all = family(b, [id]);
    const next = many ? selected.includes(id) ? selected.filter(x => !all.includes(x)) : [...selected, ...all] : all;
    select(next); return next;
  };
  const down = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button > 1 || drag.current || page.busy) return;
    focus(); help(false);
    const pos = screen(e), start = at(pos), id = idAt(e.target);
    let kind: Drag["kind"], ids = selected, adding: Item | undefined;
    if (space.current || e.button === 1 || tool === "pan") kind = "pan";
    else if (tool === "arrow") { if (id) connect(id); return; }
    else if (tool === "pen") kind = "draw";
    else if (tool !== "choose") { kind = "make"; adding = make(tool as Kind, start); }
    else if ((e.target as Element).hasAttribute("data-resize")) kind = "size";
    else if (id) {
      if (!selected.includes(id) || e.shiftKey) ids = pick(id, e.shiftKey);
      if (!ids.includes(id)) return;
      kind = "move";
    } else {
      kind = "box";
      if (!e.shiftKey) { ids = []; select([]); }
    }
    drag.current = { kind, start, points: [start], base: b, ids, adding, camera };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const motion = (e: PointerEvent<SVGSVGElement>, done: boolean) => {
    const d = drag.current;
    if (!d) return;
    if (d.base !== page.value) { cancel(); return; }
    const last = at(screen(e), d.camera), dx = last.x - d.start.x, dy = last.y - d.start.y;
    const rect = size(d.start, last);
    let next: Board | undefined;
    if (d.kind === "pan" && (dx || dy)) {
      manual.current = true;
      view({ ...d.camera, x: d.camera.x + dx * camera.z, y: d.camera.y + dy * camera.z });
    }
    if (d.kind === "move" && (dx || dy)) next = move(d.base, d.ids, dx, dy);
    if (d.kind === "size") next = { ...d.base, items: d.base.items.map(i => d.ids.includes(i.id) ? { ...i, w: Math.max(32, i.w + dx), h: Math.max(28, i.h + dy) } : i) };
    if (d.kind === "box") {
      marquee(rect);
      if (done && rect.w + rect.h > 2) select(family(b, [...d.ids, ...b.items.filter(i => overlap(i, rect)).map(i => i.id)]));
    }
    if (d.kind === "draw" || d.kind === "make") {
      if (d.kind === "draw") d.points.push(last);
      const item = d.kind === "draw" ? stroke(d.points) : rect.w > 12 && rect.h > 12 ? { ...d.adding!, ...rect } : d.adding!;
      if (done) {
        page.commit({ ...d.base, items: [...d.base.items, item] });
        if (d.kind === "make") {
          select([item.id]); setTool("choose");
          if (["note", "text", "frame"].includes(item.kind)) begin(item);
        }
      } else next = { ...d.base, items: [...d.base.items, item] };
    }
    if (done) {
      if (next) page.commit(next);
      cancel();
    } else show(next);
  };
  function cancel() { drag.current = undefined; marquee(undefined); show(undefined); }
  function erase() { page.commit(remove(b, selected)); select([]); setFrom(undefined); focus(); }
  function keys(e: KeyboardEvent) {
    if (e.target instanceof HTMLTextAreaElement) return;
    const key = e.key.toLowerCase(), mod = e.metaKey || e.ctrlKey, n = e.shiftKey ? 10 : 1;
    if (mod && key === "s") void page.save(e.shiftKey && !props.edit);
    else if (mod && (key === "z" || key === "y")) { cancel(); page.history(key === "y" || e.shiftKey); }
    else if (mod && key === "a") select(b.items.map(i => i.id));
    else if (mod && key === "g" && items.length) page.commit(group(b, selected, !e.shiftKey));
    else if (key === "escape") { cancel(); choose("choose"); select([]); }
    else if (e.target instanceof HTMLButtonElement || mod || e.altKey) return;
    else if (key === "delete" || key === "backspace") erase();
    else if (key === "0") fit();
    else if (key === "+" || key === "=" || key === "-") scale(key === "-" ? .8 : 1.25);
    else if (key === " ") space.current = true;
    else if (key === "enter") {
      const id = idAt(e.target), i = b.items.find(i => i.id === id);
      if (i && tool === "arrow") connect(i.id);
      else if (tool !== "choose" && tool !== "pan" && tool !== "arrow" && tool !== "pen") add(make(tool, at(middle())));
      else if (id && (!selected.includes(id) || e.shiftKey)) pick(id, e.shiftKey);
      else if (i || one) begin((i ?? one)!);
    } else if (key.startsWith("arrow")) {
      const dx = (Number(key === "arrowright") - Number(key === "arrowleft")) * n, dy = (Number(key === "arrowdown") - Number(key === "arrowup")) * n;
      if (items.length) page.commit(move(b, selected, dx, dy));
      else { manual.current = true; view(c => ({ ...c, x: c.x - dx * 24, y: c.y - dy * 24 })); }
    } else if (shortcuts[key]) choose(shortcuts[key]);
    else return;
    e.preventDefault(); e.stopPropagation();
  }
  const exportAs = (ext: "png" | "svg") => page.run(ext.toUpperCase(), async () => {
    const files = page.files();
    if (!files.pickSave) throw new Error(L.picker);
    const pick = await files.pickSave({ suggestedName: base(page.name).replace(/\.whiteboard$/i, "") + "." + ext, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if ("cancelled" in pick || !pick.grants[0]) return false;
    const g = pick.grants[0];
    if (extension(g.name) !== ext) throw new Error(L.extension(ext));
    let bytes: Uint8Array;
    if (ext === "svg") bytes = new TextEncoder().encode(svg(b));
    else {
      await page.api.host.call("hello", {});
      const ch = await openChannel(page.api, CHANNEL, { kind: "export" });
      try { bytes = (await ch.request({ op: "png" }, bytesOf(b))).bytes!; }
      finally { void ch.close(); }
    }
    await writeFromPage(files, g.token, bytes);
    page.say({ text: L.saved });
    return true;
  });
  const grouped = items.some(i => i.group);
  const selectedBox = items.length ? bounds(items) : undefined;
  const step = 22 * Math.max(.5, camera.z);
  return <div className="work-page wb" data-whiteboard="" data-kept={page.held} onKeyDown={keys} onKeyUp={e => { if (e.key === " ") space.current = false; }} onBlur={() => { space.current = false; }}>
    {page.top([{ id: "png", label: L.exportPng, run: () => exportAs("png") }, { id: "svg", label: L.exportSvg, run: () => exportAs("svg") }])}
    <svg ref={surface} className="wb-plane" aria-label={L.whiteboard} role="application" tabIndex={0} data-tool={tool}
      style={{ backgroundSize: step + "px " + step + "px", backgroundPosition: camera.x + "px " + camera.y + "px" }}
      onPointerDown={down} onPointerMove={e => motion(e, false)} onPointerUp={e => motion(e, true)} onPointerCancel={cancel}
      onDoubleClick={e => { const i = b.items.find(i => i.id === idAt(e.target)); if (i) begin(i); else if (!idAt(e.target)) add(make("text", at(screen(e)))); }}>
      <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.z})`}>
        {drawings(b, page.dark).map(d => <g key={d.id} role="button" tabIndex={0} aria-label={d.label} data-object={d.id} aria-pressed={selected.includes(d.id)}>
          {d.parts.map(({ tag, attrs, content }, n) => createElement(tag, { ...attrs, key: n }, content))}
          {d.arrow && <line {...d.parts[0]!.attrs} stroke="transparent" strokeWidth={14} />}
        </g>)}
        {selectedBox && <g className="wb-selection">
          <rect x={selectedBox.x - 4} y={selectedBox.y - 4} width={selectedBox.w + 8} height={selectedBox.h + 8} />
          {one && one.kind !== "pen" && <circle data-resize="" cx={one.x + one.w + 4} cy={one.y + one.h + 4} r={5 / camera.z} />}
        </g>}
        {band && <rect className="wb-band" x={band.x} y={band.y} width={band.w} height={band.h} />}
      </g>
    </svg>
    {editingItem && <Label key={editingItem.id} item={editingItem} camera={camera} done={s => setLabel(editingItem.id, s)} save={() => void page.save()} />}
    {!editingItem && tool === "choose" && (items.length > 0 || arrow) && <div className="wb-bar wb-options" role="toolbar" aria-label={L.selection}>
      {one && !["pen", "image"].includes(one.kind) && <Button icon="type" label={L.edit} act={() => begin(one)} />}
      {items.some(i => ["rect", "ellipse", "diamond", "note"].includes(i.kind)) && colors.map(color => <button key={color} type="button" aria-label={L.colors[color]} title={L.colors[color]} onClick={() => page.commit({ ...b, items: b.items.map(i => selected.includes(i.id) ? { ...i, color } : i) })}><span className="wb-swatch" style={{ background: paints[color] }} /></button>)}
      {items.length > 1 && <>
        <Button icon={grouped ? "ungroup" : "group"} label={grouped ? L.ungroup : L.group} act={() => page.commit(group(b, selected, !grouped))} />
        {alignments.map(how => <Button key={how} icon={how === "grid" ? "grid" : `objects-${how}`} label={L.align[how]} act={() => page.commit(align(b, selected, how))} />)}
      </>}
      <Button icon="trash" label={L.delete} act={erase} />
    </div>}
    {(tool === "arrow" || showHelp) && <p className="wb-hint" role="status">{showHelp ? L.hints : from ? L.end : L.start}</p>}
    <div className="wb-bar wb-tools" role="toolbar" aria-label={L.tools}>
      {(Object.keys(tools) as Tool[]).map(t => <Button key={t} icon={tools[t]} label={L[t]} on={tool === t} hint={Object.keys(shortcuts).find(k => shortcuts[k] === t)?.toUpperCase()} act={() => choose(t)} />)}
    </div>
    <div className="wb-bar wb-zoom">
      <Button icon="minus" label={L.zoomOut} act={() => scale(.8)} />
      <button type="button" aria-label={L.fit} title={L.fit} onClick={fit}>{Math.round(camera.z * 100)}%</button>
      <Button icon="plus" label={L.zoomIn} act={() => scale(1.25)} />
    </div>
    <div className="wb-help"><Button icon="question" label={L.help} on={showHelp} act={() => help(!showHelp)} /></div>
    {page.offer}
  </div>;
}

function Label({ item, camera, done, save }: { item: Item; camera: Camera; done(s: string): void; save(): void }) {
  const field = useRef<HTMLTextAreaElement>(null), ended = useRef(false);
  useLayoutEffect(() => { field.current?.focus(); field.current?.select(); }, []);
  const finish = (s: string) => { if (!ended.current) { ended.current = true; done(s); } };
  const p = center(item);
  return <textarea className="wb-label" ref={field} aria-label={L.label} defaultValue={item.text}
    style={{ left: `clamp(92px, ${camera.x + p.x * camera.z}px, 100% - 92px)`, top: `clamp(104px, ${camera.y + p.y * camera.z}px, 100% - 86px)` }}
    onBlur={e => finish(e.currentTarget.value)} onKeyDown={e => {
      if (e.nativeEvent.isComposing) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); finish(e.currentTarget.value); save(); }
      else if (e.key === "Escape") finish(item.text ?? "");
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value); }
      e.stopPropagation();
    }} />;
}
