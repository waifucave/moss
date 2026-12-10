// The 3D panel: what fills the `panel` spot keyed `scene`. The scene is a document kept by the plugin's host half
// (shared/doc.ts); the panel asks it for the document, sends every change as an operation (shared/ops.ts) and draws what
// comes back, so the person's edits and the bot's land the same way. The picture is three.js in a canvas (view.ts);
// the list and the fields beside it work without it, so a machine with no GPU can still edit the scene.
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import type { FileGrant } from "@waifucave/moss-plugin-sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EVENT_CHANGED, EVENT_EXPORT, EVENT_SNAPSHOT, type ApplyResult, type ChangedMessage, type ExportChunk, type ExportData, type ExportRequest, type ModelInfo, type Scope, type SnapshotRequest,
} from "../shared/contract";
import { SHAPES, emptyDoc, type SceneDoc, type Shape } from "../shared/doc";
import { MODEL_FORMATS, modelFormatOf } from "../shared/formats";
import type { Op } from "../shared/ops";
import { chunkBytes, sendPaced } from "./chunks";
import { EXPORT_FORMATS, exportObject } from "./export";
import { Properties } from "./Properties";
import { SceneGraph, transformOf } from "./graph";
import { describeModel } from "./model-info";
import { loadModel } from "./model-load";
import { S } from "./strings";
import { Tree } from "./Tree";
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
    const files = api.files;
    const graph = new SceneGraph({
      loadModel: (path) => loadModel(files as never, path),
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

  const writer = useMemo<WriteDeps>(() => ({
    write: async (path, data) => {
      if (api.files === undefined) throw new Error(S.saveFailed);
      await api.files.write(path, data);
    },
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
  const addGrants = useCallback(async (grants: readonly FileGrant[]) => {
    for (const g of grants) {
      if (g.kind !== "file" || modelFormatOf(g.name) === undefined) {
        setMessage(S.notAModel(g.name));
        continue;
      }
      const r = await sendRef.current({ op: "add", name: baseName(g.name), kind: { type: "model", path: g.token } });
      if (r?.ok && r.id !== undefined) setSelected(r.id);
    }
  }, []);

  useEffect(() => {
    const off = api.files?.onDrop?.((grants, refused) => {
      if (refused !== undefined && refused !== "") setMessage(refused);
      void addGrants(grants);
    });
    return () => off?.();
  }, [api, addGrants]);

  async function openModel(): Promise<void> {
    const pick = api.files?.pickOpen;
    if (pick === undefined) return;
    const r = await pick({ filters: [{ name: S.openFilter, extensions: MODEL_FORMATS.map((f) => f.ext) }] });
    if ("grants" in r) await addGrants(r.grants);
  }

  async function saveAs(ext: string): Promise<void> {
    const files = api.files;
    const graph = graphRef.current;
    if (files?.pickSave === undefined || graph === undefined) return;
    const r = await files.pickSave({ suggestedName: `scene.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (!("grants" in r) || r.grants[0] === undefined) return;
    const grant = r.grants[0];
    try {
      const bytes = await exportObject(graph.root, ext);
      const out = await writeOut(writer, `save-${Date.now().toString(36)}`, grant.token, bytes);
      setMessage(out.ok ? S.saved(grant.name) : out.error);
    } catch (e) {
      setMessage(e instanceof Error && e.message !== "" ? e.message : S.saveFailed);
    }
  }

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
        <button type="button" onClick={() => void openModel()}>{S.open}</button>
        <span role="group" aria-label="Handles" className="moss-scene__modes">
          {MODES.map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{S.modes[m]}</button>)}
        </span>
        <button type="button" onClick={() => viewRef.current?.fit(selected === null ? undefined : graphRef.current?.objectOf(selected))}>{S.fit}</button>
        <select aria-label={S.saveAs} value="" onChange={(e) => { const v = e.target.value; if (v !== "") void saveAs(v); }}>
          <option value="">{S.savePlaceholder}</option>
          {EXPORT_FORMATS.map((f) => <option key={f.ext} value={f.ext}>{f.ext.toUpperCase()}</option>)}
        </select>
      </div>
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
