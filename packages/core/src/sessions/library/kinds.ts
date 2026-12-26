import type { LibraryKind } from "@waifucave/moss-protocol";

const KINDS: Record<Exclude<LibraryKind, "file">, string> = {
  page: "html htm",
  document: "md markdown pdf txt rtf doc docx odt pages whiteboard",
  sheet: "csv tsv xls xlsx ods numbers datapage",
  slides: "ppt pptx odp key",
  picture: "png jpg jpeg gif webp svg heic avif bmp tif tiff",
  video: "mp4 mov webm mkv m4v avi",
  sound: "mp3 wav m4a ogg flac aac opus",
};
const OF = new Map(Object.entries(KINDS).flatMap(([kind, exts]) => exts.split(" ").map((e) => [e, kind as LibraryKind] as const)));
export const extOf = (name: string): string => { const dot = name.lastIndexOf("."); return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase(); };
export const libraryKind = (name: string): LibraryKind => OF.get(extOf(name)) ?? "file";

/** Shown as bytes beside the list. */
export const SHOWN_AS: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac", aac: "audio/aac",
};
const TEXTS = new Set("html htm md markdown txt csv tsv json jsonl yaml yml toml xml css js mjs cjs ts tsx jsx py rb rs go java kt swift c h cpp hpp cs sh zsh bash sql log ini conf diff patch".split(" "));
export const isText = (name: string): boolean => TEXTS.has(extOf(name));
