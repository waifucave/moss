// The ONE seam to the helper programs the video tools run (yt-dlp, its JavaScript runtime, ffmpeg). The installer
// stages them in a later slice (lead L6's general staging); until then this answers `undefined` unless a test hands it
// paths, and WebFetch says plainly that the video tools aren't installed in this build yet.
export interface Programs {
  /** The yt-dlp executable. */
  ytDlp: string;
  /** The JavaScript runtime yt-dlp needs for YouTube's player code (`--js-runtimes deno:<path>`). Only deno. */
  jsRuntime: { kind: 'deno'; path: string };
  /** The folder holding `ffmpeg` and `ffprobe` (`--ffmpeg-location`). */
  ffmpegDir: string;
}

let testPrograms: Programs | undefined;

/** The helpers, or `undefined` when this build doesn't carry them. */
export function programs(): Programs | undefined {
  return testPrograms;
}

/** Test seam: the paths `programs()` answers with (`undefined` takes them away). */
export function setProgramsForTest(p: Programs | undefined): void {
  testPrograms = p;
}
