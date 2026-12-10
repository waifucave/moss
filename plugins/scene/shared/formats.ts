// The model file types the panel loads and the preview shows, by extension, and the media type Files hands to the
// `file.preview` spot for each (the entry's key is `model/*`, so Files must name each of these `model/<subtype>`; the
// panel-files follow-up maps its extensions from this table). The loaders and exporters are three.js's own
// (`three/examples/jsm/…`, pinned with the vrm plugin).
export interface ModelFormat {
  readonly ext: string;
  readonly mediaType: `model/${string}`;
  readonly loader: string;
  /** Whether the panel can write a scene out in this format. */
  readonly exports: boolean;
}

export const MODEL_FORMATS: readonly ModelFormat[] = [
  { ext: "glb", mediaType: "model/gltf-binary", loader: "GLTFLoader", exports: true },
  { ext: "gltf", mediaType: "model/gltf+json", loader: "GLTFLoader", exports: true },
  { ext: "vrm", mediaType: "model/vrm", loader: "GLTFLoader+VRM", exports: false },
  { ext: "obj", mediaType: "model/obj", loader: "OBJLoader", exports: true },
  { ext: "stl", mediaType: "model/stl", loader: "STLLoader", exports: true },
  { ext: "ply", mediaType: "model/ply", loader: "PLYLoader", exports: true },
  { ext: "fbx", mediaType: "model/fbx", loader: "FBXLoader", exports: false },
  { ext: "usdz", mediaType: "model/vnd.usdz+zip", loader: "USDZLoader", exports: true },
];

const extOf = (path: string): string => {
  const dot = path.lastIndexOf(".");
  return dot < 0 || path.lastIndexOf("/") > dot ? "" : path.slice(dot + 1).toLowerCase();
};

export const modelFormatOf = (path: string): ModelFormat | undefined => MODEL_FORMATS.find((f) => f.ext === extOf(path));
export const modelFormatOfMediaType = (type: string): ModelFormat | undefined => MODEL_FORMATS.find((f) => f.mediaType === type);
