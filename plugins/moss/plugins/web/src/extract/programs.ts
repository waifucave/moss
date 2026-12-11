// The ONE seam to the helper programs the video tools run (yt-dlp, its JavaScript runtime, ffmpeg). The installer
// stages them under the plugin's own `bin/` folder (lead L6's general staging: the host builds the paths itself, there
// is no run-time path field); `programs()` answers them only when every one exists, otherwise `undefined`, and WebFetch
// says plainly that the video tools aren't installed in this build yet. A test can hand it paths instead.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Programs {
  /** The yt-dlp executable. */
  ytDlp: string;
  /** The JavaScript runtime yt-dlp needs for YouTube's player code (`--js-runtimes deno:<path>`). Only deno. */
  jsRuntime: { kind: 'deno'; path: string };
  /** The folder holding `ffmpeg` and `ffprobe` (`--ffmpeg-location`). */
  ffmpegDir: string;
}

/** Where the staging puts each helper under a plugin folder (`root`), for one platform:
 *  - yt-dlp on macOS: `bin/yt-dlp/yt-dlp_macos` (the onedir build, kept whole);
 *  - yt-dlp elsewhere: `bin/yt-dlp` (`.exe` on Windows), the one file each platform's release is saved as;
 *  - deno: `bin/deno` (`.exe` on Windows);
 *  - ffmpeg: the folder `bin/ffmpeg`, holding `ffmpeg` and `ffprobe` (`.exe` on Windows). */
export function helperPaths(root: string, platform: NodeJS.Platform): Programs & { files: string[] } {
  const exe = platform === 'win32' ? '.exe' : '';
  const ytDlp = platform === 'darwin' ? join(root, 'bin', 'yt-dlp', 'yt-dlp_macos') : join(root, 'bin', `yt-dlp${exe}`);
  const deno = join(root, 'bin', `deno${exe}`);
  const ffmpegDir = join(root, 'bin', 'ffmpeg');
  return {
    ytDlp, jsRuntime: { kind: 'deno', path: deno }, ffmpegDir,
    files: [ytDlp, deno, join(ffmpegDir, `ffmpeg${exe}`), join(ffmpegDir, `ffprobe${exe}`)],
  };
}

/** The staged helpers under `root`, or `undefined` unless every one of them exists. */
export function stagedPrograms(root: string, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = existsSync): Programs | undefined {
  const { files, ...p } = helperPaths(root, platform);
  return files.every((f) => exists(f)) ? p : undefined;
}

/** The web plugin's own folder (`src/extract` is two levels down in it). */
const PLUGIN_ROOT = resolve(import.meta.dir, '..', '..');

let testPrograms: Programs | undefined;

/** The helpers, or `undefined` when this build doesn't carry them. */
export function programs(): Programs | undefined {
  return testPrograms ?? stagedPrograms(PLUGIN_ROOT);
}

/** Test seam: the paths `programs()` answers with (`undefined` goes back to the staged ones). */
export function setProgramsForTest(p: Programs | undefined): void {
  testPrograms = p;
}
