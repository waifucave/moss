// The exports the Video panel offers. A static allow-list: a format is offered only if an export of it produced a file on CI (the
// acceptance unit `media` tries every format the editor lists and prints each as `format=bytes` or the refusal). The editor's own
// list (`export.formats`) says H.264 is available and the build then refuses it (no wasm threads), so that list is never the source.
// Each export writes one output file: an image sequence is never offered.
import { baseName, extOf, type AppId, type MediaApp } from "./apps";

export interface ExportKind {
  id: string;
  label: string;
  /** The one file's extension. */
  ext: string;
  /** `media`: `file.exportMedia {format}`; `command`: the editor's own export command with `{path}`; `render`: the render queue's own item (Motion). */
  via: "media" | "command" | "render";
  command?: string;
  /** Produced bytes on CI. */
  proven: boolean;
  /** An image sequence writes many files. */
  sequence: boolean;
}

/** Offered: proven to produce a file with the right beginning on CI, on macOS and Linux (run 49044934105: gif 12639, prores 976660, dnxhr 2191060,
 *  apv 998594, mjpeg 1016242, mxf-op1a 2212384, mxf-opatom 1242765, wav 961004, aiff 961014, aac 202940, mp3 201600, flac 899, edl 172, otio 8829,
 *  fcp7xml 4636, aaf 32768 bytes). */
const media = (id: string, label: string, ext: string): ExportKind => ({ id, label, ext, via: "media", proven: true, sequence: false });
const command = (id: string, label: string, ext: string, cmd: string): ExportKind => ({ id, label, ext, via: "command", command: cmd, proven: true, sequence: false });
export const EXPORTS: readonly ExportKind[] = [
  media("gif", "GIF", "gif"),
  media("prores", "Apple ProRes", "mov"),
  media("dnxhr", "Avid DNxHR", "mov"),
  media("apv", "APV", "mov"),
  media("mjpeg", "QuickTime (Motion JPEG)", "mov"),
  media("mxf-op1a", "MXF (OP1a)", "mxf"),
  media("mxf-opatom", "MXF (OP-Atom)", "mxf"),
  media("wav", "WAV", "wav"),
  media("aiff", "AIFF", "aif"),
  media("aac", "AAC (M4A)", "m4a"),
  media("mp3", "MP3", "mp3"),
  media("flac", "FLAC", "flac"),
  command("edl", "EDL", "edl", "file.exportEdl"),
  command("otio", "OpenTimelineIO", "otio", "file.exportOtio"),
  command("fcp7xml", "Final Cut Pro 7 XML", "xml", "file.exportFcp7Xml"),
  command("aaf", "AAF", "aaf", "file.exportAaf"),
];

/** Not offered. H.264 fails in this build (no wasm threads: "cannot build the 1-thread pool"), HEVC and AV1 are listed unavailable by the editor,
 *  and an image sequence writes many files (the ruling is one output file). */
export const TRIED: readonly Omit<ExportKind, "proven">[] = [
  { id: "h264", label: "H.264", ext: "mp4", via: "media", sequence: false },
  { id: "hevc", label: "H.265 (HEVC)", ext: "mp4", via: "media", sequence: false },
  { id: "av1", label: "AV1", ext: "mp4", via: "media", sequence: false },
  { id: "png", label: "PNG sequence", ext: "png", via: "media", sequence: true },
];

/** What a person is told when the MP4 formats are asked for. */
export const MP4_REFUSAL = "MP4 export isn't available in the panel yet; ProRes, DNxHR and the others are. (H.264 can't be encoded in this build.)";
/** Whether a format asked for is one of the MP4 family, refused with MP4_REFUSAL. */
export const isMp4Family = (name: string): boolean => /^(h\.?264|h\.?265|hevc|av1|avc|mp4)$/i.test(name.trim());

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

// ---- Motion ----

/** Motion's offered renders: each produced one file with the right beginning on CI (the effectcraft probe, runs 48974689417 and 48977604011: GIF
 *  14621846 bytes, WebM 854251 bytes, on macOS and Linux). */
const render = (id: string, label: string, ext: string): ExportKind => ({ id, label, ext, via: "render", proven: true, sequence: false });
export const MOTION_EXPORTS: readonly ExportKind[] = [render("gif", "GIF", "gif"), render("webm", "WebM", "webm")];

/** Not offered by Motion. H.264 fails in the editor's browser build (no wasm threads: "cannot build the 1-thread pool"); HEVC and AV1 are not
 *  offered either; a PNG sequence reaches the panel as one download per frame (147 frame files and 36 zips in the probe's run), never one file. */
export const MOTION_TRIED: readonly Omit<ExportKind, "proven">[] = [
  { id: "h264", label: "H.264", ext: "mp4", via: "render", sequence: false },
  { id: "hevc", label: "H.265 (HEVC)", ext: "mp4", via: "render", sequence: false },
  { id: "av1", label: "AV1", ext: "mp4", via: "render", sequence: false },
  { id: "png", label: "PNG sequence", ext: "png", via: "render", sequence: true },
];

/** What a person is told when an MP4 format is asked of Motion. */
export const MOTION_MP4_REFUSAL = "MP4 export isn't available in the panel yet; GIF and WebM are. (H.264 can't be encoded in this build.)";

/** The exports each editor offers, and the sentence its MP4 formats are refused with. */
export const OFFERED: Record<AppId, readonly ExportKind[]> = { filmcraft: EXPORTS, effectcraft: MOTION_EXPORTS };
export const REFUSALS: Record<AppId, string> = { filmcraft: MP4_REFUSAL, effectcraft: MOTION_MP4_REFUSAL };

export const exportsOf = (app: MediaApp): readonly ExportKind[] => OFFERED[app.id];
export const exportNamesOf = (app: MediaApp): string[] => exportsOf(app).map((e) => e.id);
/** The ids of every offered export of every editor, once each (the tool's `format` list). */
export const allExportNames = (): string[] => [...new Set(Object.values(OFFERED).flatMap((l) => l.map((e) => e.id)))];
/** An offered export of this editor by its id or label (any case). */
export function exportKindOf(app: MediaApp, name: string): ExportKind | undefined {
  const n = name.trim().toLowerCase();
  return n === "" ? undefined : exportsOf(app).find((e) => e.id === n || e.label.toLowerCase() === n);
}
