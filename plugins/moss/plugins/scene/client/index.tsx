// The 3D plugin's components. Placeholders in the skeleton: STEP 2 fills them. The panel is `ScenePanel` (the `panel`
// entry keyed `scene`) and the Files preview is `ModelPreview` (the `file.preview` entry keyed `model/*`).
export interface ScenePanelProps { app: string; session?: string; bot?: string }
export interface ModelPreviewProps { path: string; mediaType: string }

export function ScenePanel(_props: ScenePanelProps) {
  return <div className="moss-scene-box" data-testid="scene-panel">3D</div>;
}

export function ModelPreview(_props: ModelPreviewProps) {
  return <div className="moss-scene-box" data-testid="model-preview">3D</div>;
}
