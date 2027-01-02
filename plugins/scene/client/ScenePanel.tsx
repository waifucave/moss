import { kitText as viewText } from "@waifucave/moss-plugin-sdk/ui";
// The 3D panel: what fills the `panel` spot keyed `scene`. The scene is a document kept by the plugin's host half
// (shared/doc.ts); the panel asks it for the document, sends every change as an operation (shared/ops.ts) and draws what
// comes back, so the person's edits and the bot's land the same way. The picture is three.js in a canvas (view.ts);
// the list and the fields beside it work without it, so a machine with no GPU can still edit the scene.
import { MossIcon, Spot, useHoldAwake, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EVENT_CHANGED, EVENT_EXPORT, EVENT_MESH_OP, EVENT_SNAPSHOT, UNREADABLE, type ApplyResult, type ChangedMessage, type ExportChunk, type ExportData, type ExportRequest, type Elsewhere, type GetResult, type MeshOpRequest, type ModelInfo, type SceneCopy, type Scope, type SnapshotRequest,
} from "../shared/contract";
import { TOOLBAR_SPOT, type OpenedMessage } from "../shared/points";
import { SHAPES, emptyDoc, type SceneDoc, type Shape } from "../shared/doc";
import { MODEL_FORMATS, modelFormatOf } from "../shared/formats";
import type { Op } from "../shared/ops";
import { chunkBytes, sendPaced } from "./chunks";
import { EXPORT_FORMATS, exportObject } from "./export";
import { pointsReader } from "./reader";
import { Properties } from "./Properties";
import { Editors } from "./sculpt/editors";
import { SculptBar } from "./sculpt/SculptBar";
import { E } from "./sculpt/strings";
import { SceneGraph, transformOf } from "./graph";
import { describeModel } from "./model-info";
import { loadModel } from "./model-load";
import { S } from "./strings";
import { Tree } from "./Tree";
import { partsOf } from "./sculpt/parts";
import { PoseBar } from "./pose/PoseBar";
import { Poser } from "./pose/poser";
import { saveRigged } from "./pose/save-rig";
import { P } from "./pose/strings";
import { SceneView, webglAvailable, type Mode } from "./view";
import { writeOut, type WriteDeps } from "./write-out";

export interface ScenePanelProps { app?: string; session?: string; bot?: string }

const MODES: readonly Mode[] = ["translate", "rotate", "scale"];
/** While a handle is dragged, its node's new transform goes to the host at most this often (the plugin's calls are 20 a second). */
const DRAG_SEND_MS = 100;
/** How long an export waits for a model that is still loading: well under what the host half waits for the first piece (EXPORT_MS). */
const LOAD_WAIT_MS = 15_000;

export const scopeOf = (p: { session?: string; bot?: string } | undefined): Scope | undefined =>
  p?.bot !== undefined && p.bot !== "" ? { bot: p.bot } : p?.session !== undefined && p.session !== "" ? { session: p.session } : undefined;
export const sameScope = (a: Scope, b: Scope): boolean => ("session" in a ? "session" in b && a.session === b.session : "bot" in b && a.bot === b.bot);
const baseName = (name: string): string => name.replace(/\.[^.]+$/, "") || name;

const removedLine = (before: SceneDoc, now: SceneDoc): string => {
  const gone = before.nodes.filter((n) => !now.nodes.some((m) => m.id === n.id));
  return gone.length === 1 ? S.removedOne(gone[0]!.name) : S.removedMany(gone.length);
};

export function ScenePanel({ props }: { props?: ScenePanelProps }) {
  const scope = useMemo(() => scopeOf(props), [props?.session, props?.bot]);
  if (scope === undefined) return <div className="moss-scene" aria-label={S.panel}><p className="moss-scene__hint">{S.noScope}</p></div>;
  // A new scope is a new panel: its documents count their own revisions.
  return <ScenePanelFor key={"session" in scope ? `s:${scope.session}` : `b:${scope.bot}`} scope={scope} />;
}

function ScenePanelFor({ scope }: { scope: Scope }) {
  const api = usePluginApi();
  const [doc, setDoc] = useState<SceneDoc>(emptyDoc);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("translate");
  const [message, setMessage] = useState<string | null>(null);
  /** What the last change removed, whoever made it: brought back by Undo until the next change. */
  const [removed, setRemoved] = useState<{ rev: number; before: SceneDoc; strokes: boolean } | undefined>(undefined);
  const [loading, setLoading] = useState(0);
  const [gpu, setGpu] = useState(webglAvailable);
  /** Copies kept of this scene, and where a newer one is that hasn't come here. */
  const [moreCopies, setMoreCopies] = useState(false);
  const [remove, setRemove] = useState<SceneCopy | null>(null);
  const [copies, setCopies] = useState<readonly SceneCopy[]>([]);
  const [elsewhere, setElsewhere] = useState<Elsewhere | undefined>(undefined);
  /** The change that brought another environment's scene: nothing was removed by it. */
  const brought = useRef<number | undefined>(undefined);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<SceneGraph | undefined>(undefined);
  const viewRef = useRef<SceneView | undefined>(undefined);
  const docRef = useRef(doc);
  docRef.current = doc;
  /** The scene was read from the host (a sentence: why it couldn't be), and the document the objects show. */
  const got = useRef<boolean | string>(false);
  const drawnDoc = useRef<SceneDoc | undefined>(undefined);
  const editorsRef = useRef<Editors | undefined>(undefined);
  const [editOpen, setEditOpen] = useState(false);
  const [editTick, setEditTick] = useState(0);
  const [strokes, setStrokes] = useState(false);
  // Strokes on a mesh are in this page alone until they are saved: MOSS asks before it closes the panel or quits.
  useHoldAwake(strokes);
  const [paintAsked, setPaintAsked] = useState(0);
  const [poseOpen, setPoseOpen] = useState(false);
  const dragging = useRef<string | undefined>(undefined);
  const lastDragSend = useRef(0);

  const call = useCallback(<R,>(name: string, args: unknown): Promise<R> => api.host.call<R>(name, args), [api]);

  /** One operation to the host; the document it answers with replaces ours when it is newer. */
  const send = useCallback(async (op: Op): Promise<ApplyResult | undefined> => {
    try {
      const r = await call<ApplyResult>("apply", { ...scope, op });
      if (r.ok) {
        got.current = true;
        setDoc((prev) => (r.doc.rev >= prev.rev ? r.doc : prev));
        // What a remove took away is said by the line with Undo.
        setMessage(op.op === "remove" || op.op === "clear" ? null : r.note ?? null);
      } else setMessage(S.refused(r.error));
      return r;
    } catch (e) {
      setMessage(e instanceof Error && e.message !== "" ? e.message : S.callFailed);
      return undefined;
    }
  }, [call, scope]);
  const swap = async (copy: string): Promise<void> => {
    try {
      const r = await call<ApplyResult>("swap", { ...scope, copy });
      if (!r.ok) return setMessage(S.refused(r.error));
      brought.current = r.doc.rev;
      setMessage(null);
      setDoc((prev) => (r.doc.rev >= prev.rev ? r.doc : prev));
    } catch (e) {
      setMessage(e instanceof Error && e.message !== "" ? e.message : S.callFailed);
    }
  };
  const loadMore = async () => {
    try {
      const page = await call<{ copies: SceneCopy[]; moreCopies: boolean }>("copyPage", { ...scope, start: copies.length });
      setCopies((list) => [...list, ...page.copies.filter((c) => !list.some((item) => item.id === c.id))]);
      setMoreCopies(page.moreCopies);
    } catch { setMessage(S.callFailed); }
  };
  const removeCopy = async (copy: SceneCopy) => {
    try {
      const result = await call<ApplyResult>("removeCopy", { ...scope, copy: copy.id });
      if (!result.ok) return setMessage(S.refused(result.error));
      setCopies((list) => list.filter((item) => item.id !== copy.id));
      setRemove(null);
    } catch { setMessage(S.callFailed); }
  };
  const untold = copies.find((c) => c.seen !== true);
  const known = (): void => {
    setCopies((all) => all.map((c) => ({ ...c, seen: true })));
    void call("seen", { ...scope, ids: copies.map((c) => c.id) }).catch(() => {});
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  // ---- the graph and the view ---------------------------------------------------------------------------------
  useEffect(() => {
    const reader = pointsReader(api.points as never);
    const graph = new SceneGraph({
      loadModel: (path) => loadModel(reader, path),
      modelLoaded: (path, source, error) => {
        const info: ModelInfo = { scope, path, ...(source !== undefined ? describeModel(source) : { nodeNames: [], boneNames: [], triangles: 0 }), ...(error !== undefined ? { error } : {}) };
        void api.host.call("modelInfo", info).catch(() => {});
        if (error !== undefined) setMessage(S.modelFailed(path.startsWith("grant:") ? "the model" : (path.split("/").at(-1) ?? path), error));
      },
      changed: () => {
        viewRef.current?.render();
        setLoading(graph.loading);
      },
    });
    graphRef.current = graph;
    const canvas = canvasRef.current;
    let view: SceneView | undefined;
    if (canvas !== null && gpu) {
      try {
        view = new SceneView(canvas, graph, {
          pick: (id) => setSelected(id),
          moved: (id, final) => {
            const object = graph.objectOf(id);
            if (object === undefined) return;
            const now = Date.now();
            if (!final) {
              dragging.current = id;
              if (now - lastDragSend.current < DRAG_SEND_MS) return;
              lastDragSend.current = now;
            } else dragging.current = undefined;
            void sendRef.current({ op: "transform", ref: id, ...transformOf(object) });
          },
        }, { editable: true });
      } catch {
        // The probe can succeed even when the real canvas cannot allocate its renderer.
        setGpu(false);
      }
    }
    viewRef.current = view;
    const editors = new Editors({ changed: () => viewRef.current?.render(), state: () => { setEditTick((n) => n + 1); setStrokes(editorsRef.current?.unsaved === true); }, leftSculpt: () => setPaintAsked((n) => n + 1) }, () => viewRef.current?.camera);
    editorsRef.current = editors;
    graph.apply(docRef.current);
    const box = boxRef.current;
    let observer: ResizeObserver | undefined;
    if (view !== undefined && box !== null && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => view!.resize(box.clientWidth, box.clientHeight));
      observer.observe(box);
      view.resize(box.clientWidth, box.clientHeight);
      view.fit();
    }
    return () => {
      observer?.disconnect();
      editors.dispose();
      editorsRef.current = undefined;
      setStrokes(false);
      view?.dispose();
      graph.dispose();
      viewRef.current = undefined;
      graphRef.current = undefined;
    };
  }, [api, scope, gpu]);

  // The document into the graph: a diff, so a model whose path did not change stays as it is.
  useEffect(() => {
    graphRef.current?.apply(doc, dragging.current !== undefined ? { keepTransform: dragging.current } : {});
    const before = drawnDoc.current, stroked = editorsRef.current?.unsaved === true;
    drawnDoc.current = doc;
    if (graphRef.current !== undefined) editorsRef.current?.keepUnder(graphRef.current.root);
    const strokes = editorsRef.current?.unsaved === true;
    setStrokes(strokes);
    const gone = before !== undefined && doc.rev === before.rev + 1 && doc.rev !== brought.current && before.nodes.some((n) => !doc.nodes.some((m) => m.id === n.id));
    setRemoved(gone ? { rev: doc.rev, before, strokes: stroked && !strokes } : undefined);
    if (selected !== null && !doc.nodes.some((n) => n.id === selected)) setSelected(null);
  }, [doc]);
  useEffect(() => { viewRef.current?.select(selected); }, [selected, doc]);
  useEffect(() => { viewRef.current?.setMode(mode); }, [mode]);
  useEffect(() => { viewRef.current?.setPosing(poseOpen); }, [poseOpen]);

  // ---- the host: the document, its changes, and the requests only an open panel can answer ------------------------
  useEffect(() => {
    let live = true;
    call<GetResult>("get", scope).then((r) => {
      if (!live) return;
      got.current = true;
      setCopies(r.copies ?? []);
      setMoreCopies(!!r.moreCopies);
      setRemove(null);
      setElsewhere(r.elsewhere);
      setDoc((prev) => (r.doc.rev >= prev.rev ? r.doc : prev));
    }, (e: unknown) => {
      // A change heard meanwhile carried the whole scene: this read isn't needed any more.
      if (!live || got.current === true) return;
      got.current = e instanceof Error && e.message === UNREADABLE ? S.refused(UNREADABLE) : S.callFailed;
      setMessage(got.current);
    });
    const offs = [
      api.host.on(EVENT_CHANGED, (d) => {
        const m = d as ChangedMessage;
        if (!live || !sameScope(m.scope, scope)) return;
        // It carries the whole scene: a first read that failed is made good by it.
        got.current = true;
        if (m.copies !== undefined) {
          brought.current = m.doc.rev;
          setCopies(m.copies);
          setMoreCopies(!!m.moreCopies);
          setRemove(null);
          setElsewhere(undefined);
        }
        setDoc((prev) => (m.doc.rev >= prev.rev ? m.doc : prev));
      }),
      api.host.on(EVENT_SNAPSHOT, (d) => {
        const req = d as SnapshotRequest;
        if (live && sameScope(req.scope, scope)) void answerSnapshot(req);
      }),
      api.host.on(EVENT_MESH_OP, (d) => {
        const req = d as MeshOpRequest;
        if (live && sameScope(req.scope, scope)) void answerMeshOp(req);
      }),
      api.host.on(EVENT_EXPORT, (d) => {
        const req = d as ExportRequest;
        if (live && sameScope(req.scope, scope)) void answerExport(req);
      }),
    ];
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
  }, [api, scope]);

  async function answerSnapshot(req: SnapshotRequest): Promise<void> {
    const view = viewRef.current;
    const fail = (error: string) => call("snapshotDone", { id: req.id, error }).catch(() => {});
    if (view === undefined) return void (await fail(S.noGpu));
    try {
      const focus = req.focus === undefined ? undefined : graphRef.current?.objectOf(req.focus);
      if (req.focus !== undefined && focus === undefined) return void (await fail(`no node ${req.focus} in the scene`));
      const png = await view.snapshot(req.width ?? 800, req.height ?? 600, focus);
      const sent = await sendPaced(chunkBytes(png), (piece, seq, last) => call("snapshotDone", { id: req.id, seq, last, png: piece }));
      if (!sent.ok) await fail(sent.error);
    } catch (e) {
      await fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** Rigs a model node's mesh, saves it as a new glb beside its file and points the node at it (the Rig button and scene_rig). */
  async function rigNode(id: string): Promise<{ ok: true; note: string } | { ok: false; error: string }> {
    const graph = graphRef.current;
    const n = docRef.current.nodes.find((x) => x.id === id);
    if (graph === undefined || n === undefined) return { ok: false, error: `no node ${id} in the scene` };
    if (n.kind.type !== "model") return { ok: false, error: `${id} is not a model` };
    const model = graph.modelOf(id);
    if (model === undefined) return { ok: false, error: "the model is still loading in the panel: try again in a moment" };
    const r = Poser.rig(model);
    if (!r.ok) return r;
    const saved = await saveRigged(api.points as never, r.object, n.kind.path);
    if (!saved.ok) return saved;
    const set = await sendRef.current({ op: "setModel", ref: id, path: saved.path });
    if (set?.ok !== true) return { ok: false, error: set !== undefined && !set.ok ? set.error : S.callFailed };
    return { ok: true, note: `${r.note} ${P.rigged(saved.path.split("/").at(-1) ?? saved.path)}` };
  }

  /** The bot's `scene_rig`, `scene_pose` and `scene_pose_reset`: the Pose bar's own steps; a pose is written to the scene. */
  async function answerPoseOp(req: Extract<MeshOpRequest, { op: "rig" | "pose" | "poseReset" }>): Promise<{ ok: true; note: string } | { ok: false; error: string }> {
    if (req.op === "rig") return rigNode(req.node);
    const graph = graphRef.current!;
    const model = graph.modelOf(req.node);
    if (model === undefined) return { ok: false, error: graph.objectOf(req.node) === undefined ? `no node ${req.node} in the scene` : "the model is still loading in the panel (or it is not a model): try again in a moment" };
    const r = req.op === "poseReset" ? Poser.reset(model) : Poser.pose(model, { targets: req.targets as never, pins: req.pins as never, balance: req.balance, settle: req.settle });
    if (!r.ok) return r;
    const set = await sendRef.current({ op: "setPose", ref: req.node, pose: req.op === "poseReset" ? null : (r.pose ?? null) });
    if (set?.ok !== true) return { ok: false, error: set !== undefined && !set.ok ? set.error : S.callFailed };
    viewRef.current?.render();
    return { ok: true, note: r.note };
  }

  /** The bot's mesh tools (`scene_decimate`, `scene_paint`) and pose tools: the same steps the person's buttons take. */
  async function answerMeshOp(req: MeshOpRequest): Promise<void> {
    const done = (r: { ok: true; note: string } | { ok: false; error: string }) => call("meshOpDone", { id: req.id, ...r }).catch(() => {});
    const graph = graphRef.current, editors = editorsRef.current;
    const posing = req.op === "rig" || req.op === "pose" || req.op === "poseReset";
    if (graph === undefined || editors === undefined || viewRef.current === undefined) return void (await done({ ok: false, error: posing ? P.noView : E.noView }));
    try {
      if (req.op === "rig" || req.op === "pose" || req.op === "poseReset") return void (await done(await answerPoseOp(req)));
      const object = graph.objectOf(req.node);
      if (object === undefined) return void (await done({ ok: false, error: `no node ${req.node} in the scene` }));
      if (graph.loading > 0 && partsOf(object, req.node).length === 0) return void (await done({ ok: false, error: "the model is still loading in the panel: try again in a moment" }));
      await done(req.op === "decimate" ? await editors.decimateNode(object, req.node, req.ratio) : editors.paintNode(object, req.node, req.color));
    } catch (e) {
      await done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  const writer = useMemo<WriteDeps>(() => ({
    // A scene is only ever written by the host half (an export request's `viaHost`): this plugin holds no file access.
    write: async () => { throw new Error(S.saveFailed); },
    exportData: (chunk: ExportChunk) => call<ExportData>("exportData", chunk),
  }), [api, call]);

  async function answerExport(req: ExportRequest): Promise<void> {
    const done = (r: { ok: boolean; error?: string; bytes?: number }) => call("exportDone", { id: req.id, ...r }).catch(() => {});
    const graph = graphRef.current;
    if (graph === undefined) return void (await done({ ok: false, error: S.callFailed }));
    try {
      // A file without a model that belongs in it is not the scene: a model on its way is waited for, one that didn't come is said.
      const ready = () => got.current === true && drawnDoc.current === docRef.current && graph.loading === 0;
      for (const end = Date.now() + LOAD_WAIT_MS; !ready(); await new Promise((r) => setTimeout(r, 100))) {
        if (typeof got.current === "string") return void (await done({ ok: false, error: got.current }));
        if (Date.now() > end) return void (await done({ ok: false, error: S.stillLoading }));
      }
      const gone = graph.notLoaded;
      if (gone.length > 0) return void (await done({ ok: false, error: S.notLoaded(gone.join(", ")) }));
      if (!graph.drawn(req.format)) return void (await done({ ok: false, error: S.nothing }));
      const bytes = await exportObject(graph.root, req.format);
      const r = await writeOut(writer, req.id, req.path, bytes, 10, true);
      await done(r.ok ? { ok: true, bytes: r.bytes } : { ok: false, error: r.error });
    } catch (e) {
      await done({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  // ---- what the person does -----------------------------------------------------------------------------------
  const addGrants = useCallback(async (grants: readonly { token: string; name: string }[]) => {
    for (const g of grants) {
      if (modelFormatOf(g.name) === undefined) {
        setMessage(S.notAModel(g.name));
        continue;
      }
      const r = await sendRef.current({ op: "add", name: baseName(g.name), kind: { type: "model", path: g.token } });
      if (r?.ok && r.id !== undefined) setSelected(r.id);
    }
  }, []);

  // What the person opened or dropped in the files plugin's buttons (the toolbar spot): its message names the models.
  useEffect(() => {
    const off = api.points?.onMessage?.(TOOLBAR_SPOT, (m) => {
      const v = m.value as Partial<OpenedMessage> | null;
      if (v === null || typeof v !== "object" || v.scope === undefined || !sameScope(v.scope, scope)) return;
      if (typeof v.refused === "string" && v.refused !== "") setMessage(v.refused);
      if (Array.isArray(v.models)) void addGrants(v.models.filter((x) => typeof x?.token === "string" && typeof x?.name === "string"));
    });
    return () => off?.();
  }, [api, addGrants, scope]);

  const node = doc.nodes.find((n) => n.id === selected);
  return (
    <div className="moss-scene" aria-label={S.panel} onDragOver={(e) => e.preventDefault()}>
      <div className="moss-scene__bar" role="toolbar" aria-label={S.panel}>
        <select aria-label={S.addLabel} value="" onChange={(e) => {
          const v = e.target.value;
          if (v === "") return;
          void sendRef.current({ op: "add", kind: v === "group" ? { type: "group" } : { type: "primitive", shape: v as Shape } }).then((r) => { if (r?.ok && r.id !== undefined) setSelected(r.id); });
        }}>
          <option value="">{S.addPlaceholder}</option>
          {SHAPES.map((s) => <option key={s} value={s}>{S.shapes[s]}</option>)}
          <option value="group">{S.group}</option>
        </select>
        <span role="group" aria-label={viewText("moss.kit.scene.handles")} className="moss-scene__modes">
          {MODES.map((m) => <button key={m} type="button" className="moss-scene__tool" aria-label={S.modes[m]} title={S.modes[m]} aria-pressed={mode === m} onClick={() => setMode(m)}>
            <MossIcon name={m === "translate" ? "move" : m} size={18} />
          </button>)}
        </span>
        {gpu ? <button type="button" className="moss-scene__tool" aria-label={E.edit} title={E.edit} aria-pressed={editOpen} onClick={() => { setEditOpen((v) => !v); setPoseOpen(false); }}><MossIcon name="mesh" size={18} /></button> : null}
        {gpu ? <button type="button" className="moss-scene__tool" title={P.poseTitle} aria-label={P.pose} aria-pressed={poseOpen} onClick={() => { setPoseOpen((v) => !v); setEditOpen(false); }}><MossIcon name="pose" size={18} /></button> : null}
        <button type="button" className="moss-scene__tool" title={S.fit} aria-label={S.fit} onClick={() => {
          // A click handler's throw reaches no boundary and would vanish: it is said in the console (the cause is fixed where it is made).
          try { viewRef.current?.fit(selected === null ? undefined : graphRef.current?.objectOf(selected)); } catch (e) { console.error("the 3D panel's Fit to view failed", e); }
        }}><MossIcon name="fit" size={18} /></button>
        <Spot name={TOOLBAR_SPOT} props={{ scope, formats: MODEL_FORMATS.map((f) => f.ext), exports: EXPORT_FORMATS.map((f) => f.ext) }} />
      </div>
      {editOpen && gpu ? (
        <SculptBar ctx={{ graph: graphRef.current, view: viewRef.current, editors: editorsRef.current, node, tick: editTick, paintAsked, send, say: setMessage, points: api.points as never }} />
      ) : null}
      {poseOpen && gpu ? (
        <PoseBar ctx={{
          node, object: node === undefined ? undefined : node.kind.type === "model" ? graphRef.current?.modelOf(node.id) : graphRef.current?.objectOf(node.id),
          send, say: setMessage, view: viewRef.current,
          holding: (on) => graphRef.current?.holdPose(on && node !== undefined ? node.id : undefined),
          rig: async () => { if (node !== undefined) { const r = await rigNode(node.id); setMessage(r.ok ? r.note : r.error); } },
        }} />
      ) : null}
      {message !== null ? <p className="moss-scene__note" role="status">{message}</p> : null}
      {elsewhere !== undefined ? <p className="moss-scene__note" role="status">{doc.nodes.length === 0 ? S.elsewhere(elsewhere) : S.newerElsewhere(elsewhere)}</p> : null}
      {untold !== undefined ? (
        <p className="moss-scene__note" role="status">
          {S.both(untold)}{" "}
          <button type="button" className="moss-scene__link" onClick={() => void swap(untold.id)}>{S.showOther}</button>{" "}
          <button type="button" className="moss-scene__link" onClick={known}>{S.ok}</button>
        </p>
      ) : null}
      {removed !== undefined ? (
        <p className="moss-scene__note" role="status">
          {removedLine(removed.before, doc)} {removed.strokes ? `${S.strokesGone} ` : ""}
          <button type="button" className="moss-scene__link" onClick={() => void send({ op: "restore", rev: removed.rev, nodes: removed.before.nodes as never })}>{S.undo}</button>
        </p>
      ) : null}
      <div className="moss-scene__view" ref={boxRef}>
        {gpu ? <canvas ref={canvasRef} aria-label={S.viewport} /> : <p className="moss-scene__hint">{S.noGpu}</p>}
        {loading > 0 ? <p className="moss-scene__overlay" role="status">{S.loading(loading)}</p> : gpu && doc.nodes.length === 0 ? <p className="moss-scene__overlay">{S.empty}</p> : null}
      </div>
      <div className="moss-scene__side">
        <Tree
          doc={doc}
          selected={selected}
          onSelect={setSelected}
          onToggle={(n) => void send({ op: "setVisible", ref: n.id, visible: !n.visible })}
          onRemove={(n) => void send({ op: "remove", ref: n.id })}
        />
        {doc.nodes.length > 0 ? <button type="button" className="moss-scene__link" onClick={() => void send({ op: "clear" })}>{S.clear}</button> : null}
        {copies.length > 0 ? (
          <select aria-label={S.copies} value="" onChange={(e) => { if (e.target.value !== "") void swap(e.target.value); }}>
            <option value="">{S.copies}</option>
            {copies.map((c) => <option key={c.id} value={c.id}>{S.copy(c)}</option>)}
          </select>
        ) : null}
        {moreCopies ? <button type="button" className="moss-scene__link" onClick={() => void loadMore()}>{S.moreCopies}</button> : null}
        {copies.length > 0 ? <details>
          <summary>{S.removeCopy}</summary>
          {copies.map((c) => <div key={c.id} className="moss-scene__line">
            <span>{S.copy(c)}</span>
            {/* It keeps its place, greyed, while it is asked: a second press there would otherwise land on the yes. */}
            <button type="button" disabled={remove?.id === c.id} onClick={() => setRemove(c)}>{S.remove}</button>
            {remove?.id === c.id ? <>
              <button type="button" onClick={() => void removeCopy(c)}>{S.confirmRemove}</button>
              <button type="button" onClick={() => setRemove(null)}>{S.cancel}</button>
            </> : null}
          </div>)}
        </details> : null}
        <Properties node={node} send={(op) => void send(op)} />
      </div>
    </div>
  );
}
