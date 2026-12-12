// The 3D panel: what fills the `panel` spot keyed `scene`. The scene is a document kept by the plugin's host half
// (shared/doc.ts); the panel asks it for the document, sends every change as an operation (shared/ops.ts) and draws what
// comes back, so the person's edits and the bot's land the same way. The picture is three.js in a canvas (view.ts);
// the list and the fields beside it work without it, so a machine with no GPU can still edit the scene.
import { Spot, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EVENT_CHANGED, EVENT_EXPORT, EVENT_MESH_OP, EVENT_SNAPSHOT, type ApplyResult, type ChangedMessage, type ExportChunk, type ExportData, type ExportRequest, type MeshOpRequest, type ModelInfo, type Scope, type SnapshotRequest,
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
import { SceneView, webglAvailable, type Mode } from "./view";
import { writeOut, type WriteDeps } from "./write-out";

export interface ScenePanelProps { app?: string; session?: string; bot?: string }

const MODES: readonly Mode[] = ["translate", "rotate", "scale"];
/** While a handle is dragged, its node's new transform goes to the host at most this often (the plugin's calls are 20 a second). */
const DRAG_SEND_MS = 100;

export const scopeOf = (p: { session?: string; bot?: string } | undefined): Scope | undefined =>
  p?.bot !== undefined && p.bot !== "" ? { bot: p.bot } : p?.session !== undefined && p.session !== "" ? { session: p.session } : undefined;
export const sameScope = (a: Scope, b: Scope): boolean => ("session" in a ? "session" in b && a.session === b.session : "bot" in b && a.bot === b.bot);
const baseName = (name: string): string => name.replace(/\.[^.]+$/, "") || name;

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
  const [loading, setLoading] = useState(0);
  const gpu = useMemo(() => webglAvailable(), []);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<SceneGraph | undefined>(undefined);
  const viewRef = useRef<SceneView | undefined>(undefined);
  const docRef = useRef(doc);
  docRef.current = doc;
  const editorsRef = useRef<Editors | undefined>(undefined);
  const [editOpen, setEditOpen] = useState(false);
  const [editTick, setEditTick] = useState(0);
  const [paintAsked, setPaintAsked] = useState(0);
  const dragging = useRef<string | undefined>(undefined);
  const lastDragSend = useRef(0);

  const call = useCallback(<R,>(name: string, args: unknown): Promise<R> => api.host.call<R>(name, args), [api]);

  /** One operation to the host; the document it answers with replaces ours when it is newer. */
  const send = useCallback(async (op: Op): Promise<ApplyResult | undefined> => {
    try {
      const r = await call<ApplyResult>("apply", { ...scope, op });
      if (r.ok) {
        setDoc((prev) => (r.doc.rev >= prev.rev ? r.doc : prev));
        setMessage(r.note ?? null);
      } else setMessage(S.refused(r.error));
      return r;
    } catch (e) {
      setMessage(e instanceof Error && e.message !== "" ? e.message : S.callFailed);
      return undefined;
    }
  }, [call, scope]);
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
        view = undefined;
      }
    }
    viewRef.current = view;
    const editors = new Editors({ changed: () => viewRef.current?.render(), state: () => setEditTick((n) => n + 1), leftSculpt: () => setPaintAsked((n) => n + 1) }, () => viewRef.current?.camera);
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
      view?.dispose();
      graph.dispose();
      viewRef.current = undefined;
      graphRef.current = undefined;
    };
  }, [api, scope, gpu]);

  // The document into the graph: a diff, so a model whose path did not change stays as it is.
  useEffect(() => {
    graphRef.current?.apply(doc, dragging.current !== undefined ? { keepTransform: dragging.current } : {});
    if (selected !== null && !doc.nodes.some((n) => n.id === selected)) setSelected(null);
  }, [doc]);
  useEffect(() => { viewRef.current?.select(selected); }, [selected, doc]);
  useEffect(() => { viewRef.current?.setMode(mode); }, [mode]);

  // ---- the host: the document, its changes, and the requests only an open panel can answer ------------------------
  useEffect(() => {
    let live = true;
    call<{ doc: SceneDoc }>("get", scope).then((r) => { if (live) setDoc((prev) => (r.doc.rev >= prev.rev ? r.doc : prev)); }, () => { if (live) setMessage(S.callFailed); });
    const offs = [
      api.host.on(EVENT_CHANGED, (d) => {
        const m = d as ChangedMessage;
        if (live && sameScope(m.scope, scope)) setDoc((prev) => (m.doc.rev >= prev.rev ? m.doc : prev));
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

  /** The bot's `scene_decimate` / `scene_paint`: the same steps the person's buttons take, with the same undo. */
  async function answerMeshOp(req: MeshOpRequest): Promise<void> {
    const done = (r: { ok: true; note: string } | { ok: false; error: string }) => call("meshOpDone", { id: req.id, ...r }).catch(() => {});
    const graph = graphRef.current, editors = editorsRef.current;
    if (graph === undefined || editors === undefined || viewRef.current === undefined) return void (await done({ ok: false, error: E.noView }));
    try {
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
        <span role="group" aria-label="Handles" className="moss-scene__modes">
          {MODES.map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{S.modes[m]}</button>)}
        </span>
        {gpu ? <button type="button" aria-pressed={editOpen} onClick={() => setEditOpen((v) => !v)}>{E.edit}</button> : null}
        <button type="button" onClick={() => viewRef.current?.fit(selected === null ? undefined : graphRef.current?.objectOf(selected))}>{S.fit}</button>
        <Spot name={TOOLBAR_SPOT} props={{ scope, formats: MODEL_FORMATS.map((f) => f.ext), exports: EXPORT_FORMATS.map((f) => f.ext) }} />
      </div>
      {editOpen && gpu ? (
        <SculptBar ctx={{ graph: graphRef.current, view: viewRef.current, editors: editorsRef.current, node, tick: editTick, paintAsked, send, say: setMessage, points: api.points as never }} />
      ) : null}
      {message !== null ? <p className="moss-scene__note" role="status">{message}</p> : null}
      <div className="moss-scene__view" ref={boxRef}>
        {gpu ? <canvas ref={canvasRef} aria-label={S.viewport} /> : <p className="moss-scene__hint">{S.noGpu}</p>}
        {loading > 0 ? <p className="moss-scene__overlay" role="status">{S.loading(loading)}</p> : doc.nodes.length === 0 ? <p className="moss-scene__overlay">{S.empty}</p> : null}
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
        <Properties node={node} send={(op) => void send(op)} />
      </div>
    </div>
  );
}
