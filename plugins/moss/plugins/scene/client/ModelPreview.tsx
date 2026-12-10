// The Files preview of a 3D model file (the `file.preview` entry keyed `model/*`): a small read-only viewer that orbits,
// and a button that puts the model into the session's 3D scene.
import { useMountContext, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ApplyResult } from "../shared/contract";
import type { SceneDoc } from "../shared/doc";
import { SceneGraph } from "./graph";
import { loadModel } from "./model-load";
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
  const gpu = useMemo(() => webglAvailable(), []);
  const path = props.path;

  useEffect(() => {
    setState("loading");
    let view: SceneView | undefined;
    const graph = new SceneGraph({
      loadModel: (p) => loadModel(api.files as never, p),
      modelLoaded: (_p, source, error) => {
        if (error !== undefined || source === undefined) {
          setState("failed");
          setNote(error ?? S.previewFailed);
          return;
        }
        setState("ready");
        view?.fit();
      },
      changed: () => view?.render(),
    });
    const canvas = canvasRef.current;
    if (canvas !== null && gpu) {
      try {
        view = new SceneView(canvas, graph, { pick: () => {}, moved: () => {} }, { editable: false });
      } catch {
        view = undefined;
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

  const scope = mount.session !== undefined && mount.session !== "" ? { session: mount.session } : mount.bot !== undefined && mount.bot !== "" ? { bot: mount.bot } : undefined;

  async function openIn3d(): Promise<void> {
    if (scope === undefined) return setNote(S.noScope);
    try {
      const r = await api.host.call<ApplyResult>("apply", { ...scope, op: { op: "add", name: nameOf(path), kind: { type: "model", path } } });
      if (!r.ok) return setNote(S.refused(r.error));
      // Showing the panel is the person's own click's act; without the shell's control the model is added and the panel is theirs to open.
      await api.shell?.openPanel?.("scene").catch(() => {});
      setNote(S.addedTo3d);
    } catch (e) {
      setNote(e instanceof Error && e.message !== "" ? e.message : S.callFailed);
    }
  }

  return (
    <div className="moss-scene moss-scene--preview" aria-label={S.preview} data-state={state}>
      <div className="moss-scene__view" ref={boxRef}>
        {gpu ? <canvas ref={canvasRef} aria-label={S.viewport} /> : <p className="moss-scene__hint">{S.noGpu}</p>}
        {state === "loading" ? <p className="moss-scene__overlay" role="status">{S.loading(1)}</p> : null}
      </div>
      <div className="moss-scene__bar">
        <button type="button" onClick={() => void openIn3d()}>{S.openIn3d}</button>
        {note !== null ? <span className="moss-scene__note" role="status">{note}</span> : null}
      </div>
    </div>
  );
}
