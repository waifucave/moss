// The media type a file's name says, for the files the panel hands to the `file.preview` spot instead of reading them as
// text: pictures and binary documents, which a text read can't show. Anything else is read as text, as before.
const TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml", ico: "image/x-icon",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  pdf: "application/pdf",
  // The scene plugin fills model/* and reads through scene-files, including for text-based models.
  glb: "model/gltf-binary", gltf: "model/gltf+json", vrm: "model/vrm",
  obj: "model/obj", stl: "model/stl", ply: "model/ply", fbx: "model/fbx", usdz: "model/vnd.usdz+zip",
};

/** The media type for a file's name, or undefined for a file the panel reads as text. */
export function previewTypeOf(path: string): string | undefined {
  const dot = path.lastIndexOf(".");
  return dot < 0 || path.lastIndexOf("/") > dot ? undefined : TYPES[path.slice(dot + 1).toLowerCase()];
}
