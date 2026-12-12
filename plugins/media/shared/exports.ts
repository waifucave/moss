// The exports the Video panel offers. A static allow-list: a format is offered only if an export of it produced a file on CI (the
// acceptance unit `media` tries every format the editor lists and prints each as `format=bytes` or the refusal). The editor's own
// list (`export.formats`) says H.264 is available and the build then refuses it (no wasm threads), so that list is never the source.
// Each export writes one output file: an image sequence is never offered.
import { baseName, extOf } from "./apps";

export interface ExportKind {
  id: string;
  label: string;
  /** The one file's extension. */
  ext: string;
  /** `media`: `file.exportMedia {format}`; `command`: the editor's own export command with `{path}`. */
  via: "media" | "command";
  command?: string;
  /** Produced bytes on CI. */
  proven: boolean;
  /** An image sequence writes many files. */
  sequence: boolean;
}

/** Offered: proven to produce bytes. */
export const EXPORTS: readonly ExportKind[] = [
  { id: "gif", label: "GIF", ext: "gif", via: "media", proven: true, sequence: false },
  // Interchange files, each made by the editor's own export command on CI (run 49013033562: edl 172, otio 8829, fcp7xml 4636, aaf 32768 bytes).
  { id: "edl", label: "EDL", ext: "edl", via: "command", command: "file.exportEdl", proven: true, sequence: false },
  { id: "otio", label: "OpenTimelineIO", ext: "otio", via: "command", command: "file.exportOtio", proven: true, sequence: false },
  { id: "fcp7xml", label: "Final Cut Pro 7 XML", ext: "xml", via: "command", command: "file.exportFcp7Xml", proven: true, sequence: false },
  { id: "aaf", label: "AAF", ext: "aaf", via: "command", command: "file.exportAaf", proven: true, sequence: false },
];

/** Tried on CI and not offered (yet): H.264 fails in this build, the rest are printed by the unit until they are proven. */
export const TRIED: readonly Omit<ExportKind, "proven">[] = [
  { id: "h264", label: "H.264", ext: "mp4", via: "media", sequence: false },
  { id: "prores", label: "Apple ProRes", ext: "mov", via: "media", sequence: false },
  { id: "dnxhr", label: "Avid DNxHR", ext: "mov", via: "media", sequence: false },
  { id: "apv", label: "APV", ext: "mov", via: "media", sequence: false },
  { id: "mjpeg", label: "QuickTime (Motion JPEG)", ext: "mov", via: "media", sequence: false },
  { id: "png", label: "PNG", ext: "png", via: "media", sequence: false },
];

export const exportNames = (): string[] => EXPORTS.map((e) => e.id);

/** An offered export by its id or its label (any case); undefined for one that isn't offered (H.264 among them). */
export function exportKind(name: string): ExportKind | undefined {
  const n = name.trim().toLowerCase();
  return n === "" ? undefined : EXPORTS.find((e) => e.id === n || e.label.toLowerCase() === n);
}

/** Why `path` isn't a file this export writes, or undefined when it is. */
export function wrongExtension(kind: ExportKind, path: string): string | undefined {
  return extOf(path) === kind.ext ? undefined : `a ${kind.label} export is written to a .${kind.ext} file; ${baseName(path)} isn't one`;
}
