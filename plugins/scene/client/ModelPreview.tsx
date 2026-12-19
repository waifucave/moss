// The Files preview of a 3D model file (the `file.preview` entry keyed `model/*`): a small read-only viewer that orbits,
// and a button that puts the model into the session's 3D scene.
import { useMountContext, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useRef, useState } from "react";
import { type ApplyResult } from "../shared/contract";
import type { SceneDoc } from "../shared/doc";
import { SceneGraph } from "./graph";
import { scopeOf } from "./ScenePanel";
import { loadModel } from "./model-load";
import { pointsReader } from "./reader";
import { S } from "./strings";
import { SceneView, webglAvailable } from "./view";

export interface ModelPreviewProps { path: string; mediaType: string }

const nameOf = (path: string): string => (path.split("/").at(-1) ?? path).replace(/\.[^.]+$/, "") || "model";

/** A one-node scene document for a file. */
export function previewDoc(path: string): SceneDoc {
  return { v: 1, rev: 1, next: 2, nodes: [{ id: "n1", name: nameOf(path), parent: null, kind: { type: "model", path }, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], visible: true }] };
}

export function ModelPreview({ props }: { props: ModelPreviewProps }) {
  const api = usePluginApi();
  const mount = useMountContext();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [note, setNote] = useState<string | null>(null);
  const [gpu, setGpu] = useState(webglAvailable);
  const path = props.path;

  useEffect(() => {
    setState("loading");
    const reader = pointsReader(api.points as never);
    let view: SceneView | undefined;
    let fitted = false;
    const graph = new SceneGraph({
      loadModel: (p) => loadModel(reader, p),
      modelLoaded: (_p, source, error) => {
        if (error !== undefined || source === undefined) {
          setState("failed");
          setNote(error ?? S.previewFailed);
          return;
        }
        setState("ready");
      },
      // The model is in its holder a moment after its load is reported: frame it once it is there.
      changed: () => {
        view?.render();
        if (!fitted && (graph.objectOf("n1")?.children.length ?? 0) > 0) {
          fitted = true;
          view?.fit();
        }
      },
    });
    const canvas = canvasRef.current;
    if (canvas !== null && gpu) {
      try {
        view = new SceneView(canvas, graph, { pick: () => {}, moved: () => {} }, { editable: false });
      } catch {
        // The probe can succeed even when the real canvas cannot allocate its renderer.
        setGpu(false);
      }
    }
    graph.apply(previewDoc(path));
    const box = boxRef.current;
    let observer: ResizeObserver | undefined;
    if (view !== undefined && box !== null && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => view!.resize(box.clientWidth, box.clientHeight));
      observer.observe(box);
      view.resize(box.clientWidth, box.clientHeight);
    }
    return () => {
      observer?.disconnect();
      view?.dispose();
      graph.dispose();
    };
  }, [api, path, gpu]);

  const scope = scopeOf(mount);

  async function openIn3d(): Promise<void> {
    if (scope === undefined) return setNote(S.noScope);
    // Opening the panel is asked first: it counts only inside the click that asked.
    const opening = api.shell?.openPanel?.("scene");
    opening?.catch(() => {});
    try {
      const r = await api.host.call<ApplyResult>("apply", { ...scope, op: { op: "add", name: nameOf(path), kind: { type: "model", path } } });
      if (!r.ok) return setNote(S.refused(r.error));
      await opening?.catch(() => {});
      setNote(S.addedTo3d);
    } catch (e) {
      setNote(e instanceof Error && e.message !== "" ? e.message : S.callFailed);
    }
  }

  return (
    <div className="moss-scene moss-scene--preview" aria-label={S.preview} data-state={state}>
      <div className="moss-scene__view" ref={boxRef}>
        {gpu ? <canvas ref={canvasRef} aria-label={S.viewport} /> : <p className="moss-scene__hint">{S.noGpu}</p>}
        {gpu && state === "loading" ? <p className="moss-scene__overlay" role="status">{S.loading(1)}</p> : null}
      </div>
      <div className="moss-scene__bar">
        <button type="button" onClick={() => void openIn3d()}>{S.openIn3d}</button>
        {note !== null ? <span className="moss-scene__note" role="status">{note}</span> : null}
      </div>
    </div>
  );
}
