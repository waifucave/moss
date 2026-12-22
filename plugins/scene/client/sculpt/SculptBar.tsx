// The mesh-editing bar of the 3D panel: sculpt, paint, simplify and save for the selected node. It holds no mesh state of
// its own: the meshes' editors live in `Editors` (editors.ts), and this draws their controls and starts and stops them.
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ApplyResult } from "../../shared/contract";
import type { SceneNode } from "../../shared/doc";
import type { Op } from "../../shared/ops";
import { RATIO_MAX, RATIO_MIN } from "../../shared/mesh-ops";
import type { SceneGraph } from "../graph";
import type { SceneView } from "../view";
import { chunkBytes, sendPaced } from "../chunks";
import { S as ES } from "../strings";
import { FILES_PLUGIN, MODELS_POINT, type SaveMeshAnswer } from "../../shared/points";
import { TOOLS, type SculptTool } from "./editor";
import type { Editors } from "./editors";
import { partsOf } from "./parts";
import { exportNodeAlone } from "./save";
import { E } from "./strings";

export type EditMode = "sculpt" | "paint" | "simplify";

export interface SculptCtx {
  graph: SceneGraph | undefined;
  view: SceneView | undefined;
  editors: Editors | undefined;
  node: SceneNode | undefined;
  /** Bumps whenever an editor's state changes, so this redraws its buttons. */
  tick: number;
  /** Counts the times something stopped sculpting for a paint-all (the bot's tool): the bar moves to Paint. */
  paintAsked: number;
  send(op: Op): Promise<ApplyResult | undefined>;
  say(message: string | null): void;
  points: {
    entries(point: string): Promise<{ pluginId: string; entryId: string }[]>;
    call<R = unknown>(point: string, entry: { pluginId: string; entryId: string }, field: string, args?: unknown): Promise<R>;
  };
}

export function SculptBar({ ctx }: { ctx: SculptCtx }) {
  const { graph, view, editors, node } = ctx;
  const [mode, setMode] = useState<EditMode>("sculpt");
  const [partIndex, setPartIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [keep, setKeep] = useState(50);
  const [, redraw] = useState(0);
  const id = node?.id;
  const object = id === undefined ? undefined : graph?.objectOf(id);
  // The parts are read again when the editors say something changed (a simplify changes a part's triangle count).
  const parts = useMemo(() => (object === undefined || id === undefined ? [] : partsOf(object, id)), [object, id, ctx.tick]);
  const part = parts[Math.min(partIndex, Math.max(parts.length - 1, 0))];
  const editor = part === undefined || editors === undefined ? undefined : editors.of(part.mesh, part.name);

  useEffect(() => setPartIndex(0), [id]);
  // Only a paint-all that comes while the bar is open moves it (the count it saw when it opened is not one).
  const seenPaintAsked = useRef(ctx.paintAsked);
  useEffect(() => {
    if (ctx.paintAsked === seenPaintAsked.current) return;
    seenPaintAsked.current = ctx.paintAsked;
    setMode((m) => (m === "sculpt" ? "paint" : m));
  }, [ctx.paintAsked]);

  // Start and stop the brush as the choice changes; leaving the bar (or the node) puts the view back to ordinary.
  useEffect(() => {
    const canvas = view?.element;
    if (editor === undefined || editors === undefined || view === undefined || canvas === undefined) return;
    if (mode === "simplify") {
      editors.deactivateAll();
      view.setEditing(false);
      return;
    }
    const why = editor.refusal(mode === "sculpt");
    if (why !== undefined) {
      editors.deactivateAll();
      view.setEditing(false);
      ctx.say(why);
      return;
    }
    editors.activate(editor);
    view.setEditing(true);
    try {
      if (mode === "sculpt") ctx.say(editor.sculpt(canvas) ?? null);
      else {
        editor.startPaint(canvas);
        ctx.say(null);
      }
    } catch (e) {
      ctx.say(e instanceof Error ? e.message : String(e));
    }
    return () => {
      editor.deactivate();
      view.setEditing(false);
    };
  }, [editor, editors, view, mode]);

  useEffect(() => () => editors?.deactivateAll(), [editors]);

  if (node === undefined || object === undefined) return <p className="moss-scene__hint">{E.noMesh}</p>;
  if (parts.length === 0) return <p className="moss-scene__hint">{E.noParts}</p>;
  if (editor === undefined || part === undefined) return <p className="moss-scene__hint">{E.noView}</p>;
  const s = editor.settings;
  const dirty = editors?.dirty(object, node.id) === true;
  const refusal = editor.refusal(mode === "sculpt");
  const set = <K extends keyof typeof s>(k: K, v: (typeof s)[K]) => { editor.set(k, v); redraw((n) => n + 1); };

  async function simplify(): Promise<void> {
    if (editors === undefined || object === undefined || id === undefined) return;
    setBusy(true);
    try {
      // Each part of the node on its own; a part that can't is named in the answer.
      const r = await editors.decimateNode(object, id, keep / 100);
      ctx.say(r.ok ? r.note : r.error);
    } finally {
      setBusy(false);
      redraw((n) => n + 1);
    }
  }

  async function save(): Promise<void> {
    if (graph === undefined || editors === undefined || object === undefined || node === undefined) return;
    setBusy(true);
    try {
      editors.deactivateAll();
      const bytes = await exportNodeAlone(object, node.id);
      // The files plugin writes it next to the original (this plugin holds no file access) and says where.
      const entry = (await ctx.points.entries(MODELS_POINT)).find((e) => e.pluginId === FILES_PLUGIN);
      if (entry === undefined) return void ctx.say(ES.noFilesPlugin);
      const id = `mesh-${Date.now().toString(36)}`;
      const from = node.kind.type === "model" ? node.kind.path : null;
      let answer: SaveMeshAnswer | undefined;
      const sent = await sendPaced(chunkBytes(bytes), async (data, seq, last) => {
        const r = await ctx.points.call<SaveMeshAnswer>(MODELS_POINT, { pluginId: entry.pluginId, entryId: entry.entryId }, "saveMesh", { id, seq, last, data, path: from });
        if (!r.ok) throw new Error(r.error);
        if (last) answer = r;
      });
      if (!sent.ok) return void ctx.say(sent.error);
      if (answer?.ok !== true || answer.path === undefined) return void ctx.say(E.saveFailed);
      // The edits are in the file now: the node loads it from there, so the old objects (and their editors) go.
      editors.release(object, node.id);
      const done = await ctx.send({ op: "setModel", ref: node.id, path: answer.path });
      if (done?.ok === true) ctx.say(E.savedAs(answer.path.split("/").at(-1) ?? answer.path));
    } catch (e) {
      ctx.say(e instanceof Error && e.message !== "" ? e.message : E.saveFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="moss-scene__edit" role="group" aria-label={E.bar}>
      <div className="moss-scene__bar">
        {parts.length > 1 ? (
          <select aria-label={E.part} value={Math.min(partIndex, parts.length - 1)} onChange={(e) => setPartIndex(Number(e.target.value))}>
            {parts.map((p, i) => <option key={i} value={i}>{E.partOption(p.name, p.triangles, p.refusal)}</option>)}
          </select>
        ) : null}
        <span role="group" aria-label={E.bar} className="moss-scene__modes">
          {(["sculpt", "paint", "simplify"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}><MossIcon name={m === "paint" ? "brush" : m} />{E.modes[m]}</button>)}
        </span>
        <button type="button" className="moss-scene__tool" title={E.undo} aria-label={E.undo} disabled={!editor.canUndo || busy} onClick={() => { editor.undo(); redraw((n) => n + 1); }}><MossIcon name="undo" size={18} /></button>
        <button type="button" className="moss-scene__tool" title={E.redo} aria-label={E.redo} disabled={!editor.canRedo || busy} onClick={() => { editor.redo(); redraw((n) => n + 1); }}><MossIcon name="redo" size={18} /></button>
        <span className="moss-scene__hint-inline">{E.triangles(editor.triangles)}</span>
        <button type="button" title={E.saveTitle} disabled={!dirty || busy} onClick={() => void save()}><MossIcon name="save-as" />{E.save}</button>
        {dirty ? <span className="moss-scene__hint-inline">{E.unsaved}</span> : null}
      </div>
      {refusal !== undefined ? <p className="moss-scene__note" role="status">{refusal}</p> : null}
      {mode === "sculpt" && refusal === undefined ? (
        <div className="moss-scene__bar">
          <MossIcon name={s.tool} size={18} />
          <select aria-label={E.brush} value={s.tool} onChange={(e) => set("tool", e.target.value as SculptTool)}>
            {TOOLS.map((t) => <option key={t} value={t}>{E.tools[t]}</option>)}
          </select>
          <label className="moss-scene__line"><span>{E.size}</span><input type="range" min={5} max={500} step={1} value={s.size} onChange={(e) => set("size", Number(e.target.value))} /></label>
          <label className="moss-scene__line"><span>{E.strength}</span><input type="range" min={0} max={1} step={0.01} value={s.strength} onChange={(e) => set("strength", Number(e.target.value))} /></label>
          <label className="moss-scene__line"><span>{E.detail}</span><input type="range" min={0} max={1} step={0.05} title={E.detailHint} value={s.detail} onChange={(e) => set("detail", Number(e.target.value))} /></label>
          <label className="moss-scene__line"><input type="checkbox" checked={s.negative} onChange={(e) => set("negative", e.target.checked)} /><span>{E.invert}</span></label>
          <p className="moss-scene__note">{E.dragHint} {E.noSymmetry}</p>
        </div>
      ) : null}
      {mode === "paint" && refusal === undefined ? (
        <div className="moss-scene__bar">
          <label className="moss-scene__line"><span>{E.colour}</span><input type="color" value={editor.paint.color} onChange={(e) => { editor.paint.color = e.target.value; redraw((n) => n + 1); }} /></label>
          <label className="moss-scene__line"><span>{E.radius}</span><input type="range" min={0.005} max={1} step={0.005} value={editor.paint.radius} onChange={(e) => { editor.paint.radius = Number(e.target.value); redraw((n) => n + 1); }} /></label>
          <label className="moss-scene__line"><span>{E.strength}</span><input type="range" min={0.05} max={1} step={0.05} value={editor.paint.strength} onChange={(e) => { editor.paint.strength = Number(e.target.value); redraw((n) => n + 1); }} /></label>
          <button type="button" disabled={busy} onClick={() => { editor.fill(editor.paint.color); redraw((n) => n + 1); }}><MossIcon name="fill-color" />{E.fill}</button>
          <p className="moss-scene__note">{E.paintHint} {E.dragHint}</p>
        </div>
      ) : null}
      {mode === "simplify" ? (
        <div className="moss-scene__bar">
          <label className="moss-scene__line"><span>{E.keep}</span><input type="range" min={Math.round(RATIO_MIN * 100)} max={Math.round(RATIO_MAX * 100)} step={1} value={keep} onChange={(e) => setKeep(Number(e.target.value))} /><output>{keep}%</output></label>
          <button type="button" disabled={busy || refusal !== undefined && editor.refusal(false) !== undefined} onClick={() => void simplify()}><MossIcon name="simplify" />{busy ? E.working : E.simplify}</button>
          <button type="button" disabled title={E.booleanNone}><MossIcon name="combine" />{E.boolean}</button>
          <p className="moss-scene__note">{E.booleanNone}</p>
        </div>
      ) : null}
    </section>
  );
}
