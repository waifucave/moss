// MIT License, Copyright (c) 2026 yanlingLabs. Adapted from video-extract-mcp's src/resolve/ytdlp.ts: the error
// classifier is ported as it was; the run is MOSS's (two runs, a size check between them, no quality cap, no captions,
// no cookies). The caption fetching, the manual-subtitle retry, the range retry and the cookie retry served the dropped
// transcript half, or ran as the person, and are not carried over.
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { run } from '../util/run';
import { rangePastEnd } from '../util/range';
import type { Programs } from '../programs';
import type { ResolveFailure } from '../types';
import { NOT_AVAILABLE_YET, type SignInSeam } from '../seam';

export { rangePastEnd };

export function classifyYtDlpError(stderr: string): ResolveFailure {
  const s = stderr.toLowerCase();
  if (/drm|widevine|protected by drm/.test(s)) {
    return { status: 'unsupported', reason: 'drm_protected', message: 'DRM-protected media', resolvedBy: 'ytdlp' };
  }
  if (/sign in|log in|login required|private video|members-only|age.?restricted|cookies/.test(s)) {
    return { status: 'auth_required', message: 'Authentication required', resolvedBy: 'ytdlp' };
  }
  if (/video unavailable|not available|has been removed|does not exist|404/.test(s)) {
    return { status: 'not_found', message: 'Media not found', resolvedBy: 'ytdlp' };
  }
  if (/unsupported url|no video formats|no suitable extractor/.test(s)) {
    return { status: 'unsupported', reason: 'extractor_unsupported', message: 'No extractor for this URL', resolvedBy: 'ytdlp' };
  }
  // The platform served metadata but refused the media transfer. Deliberately its own status rather than
  // extractor_failed: extractor_failed reads terminal ("this video cannot be had"), while this is nearly always
  // temporary and clears on its own. Ordered AFTER the auth check on purpose: "Sign in to confirm you're not a bot" is
  // bot-detection too, but a sign-in genuinely resolves it, so it stays auth_required. A bare 403 has no such remedy.
  if (/http error 403|403: forbidden|403 forbidden|http error 429|429: too many requests|too many requests|rate.?limit/.test(s)) {
    return {
      status: 'rate_limited',
      message: 'The platform served metadata but refused to hand over the media (HTTP 403/429). This is usually temporary '
        + 'rate limiting rather than a permanent failure: the same request often succeeds a few minutes later.',
      resolvedBy: 'ytdlp',
    };
  }
  // A raw "ffmpeg exited with code N" tells a caller nothing it can act on. Deliberately NOT reported as rate_limited:
  // without a 403/429 anywhere in stderr there is no evidence it was throttling.
  const ff = /ffmpeg exited with code (\d+)/.exec(s);
  if (ff) {
    return {
      status: 'extractor_failed',
      message: `ffmpeg could not fetch or mux the media (exit ${ff[1]}). Raw: ${stderr.slice(-200).trim()}`,
      resolvedBy: 'ytdlp',
    };
  }
  // Debug lines are dropped before the tail is taken, so a traceback does not bury what actually went wrong.
  const meaningful = stderr.split('\n')
    .filter((l) => !/^\s*\[debug\]/.test(l) && !/^\s+File "/.test(l) && !/^\s+self\./.test(l))
    .join('\n');
  return {
    status: 'extractor_failed',
    message: meaningful.slice(-300).trim() || stderr.slice(-300).trim() || 'yt-dlp failed',
    resolvedBy: 'ytdlp',
  };
}

// ---- what the bot may ask for --------------------------------------------------------------------------------------

export const CONTAINERS = ['mp4', 'mkv', 'webm', 'mov'] as const;
export type Container = (typeof CONTAINERS)[number];

/** The optional fields of a WebFetch call that shape the video. Nothing here is a cap by default: with none of them set,
 *  the best resolution and frame rate the site has are taken. */
export interface Wanted {
  /** The tallest picture wanted, in pixels: the best at or under it (the smallest above it when nothing is under). */
  maxHeight?: number;
  /** The highest frame rate wanted. */
  fps?: number;
  /** The container a video and its audio are merged into; the streams are copied, never re-encoded. */
  container?: Container;
  /** Only the audio, in the format the site has it (no re-encoding: this build's ffmpeg only copies). */
  audioOnly?: boolean;
}

/** The format selection: yt-dlp's own default sort picks the best, and a limit only ever narrows it on request. */
export function formatArgs(w: Wanted): string[] {
  if (w.audioOnly === true) return ['-f', 'ba/b', '-x', '--audio-format', 'best'];
  const sort: string[] = [];
  if (w.maxHeight !== undefined) sort.push(`res:${w.maxHeight}`);
  if (w.fps !== undefined) sort.push(`fps:${w.fps}`);
  return [
    '-f', 'bv*+ba/b',
    ...(sort.length > 0 ? ['-S', sort.join(',')] : []),
    // "mp4/mkv": the first of these that can hold the chosen streams as they are, so the best quality is never given
    // up to fit a container.
    '--merge-output-format', w.container ?? 'mp4/mkv',
  ];
}

/** The arguments every run has, whatever it does. */
export function baseArgs(p: Programs, env: NodeJS.ProcessEnv): string[] {
  const proxy = (env.HTTPS_PROXY ?? env.https_proxy ?? '').trim();
  return [
    '--ignore-config', '--no-playlist', '-I', '1', '--match-filters', '!is_live',
    '--js-runtimes', `${p.jsRuntime.kind}:${p.jsRuntime.path}`,
    '--ffmpeg-location', p.ffmpegDir,
    // This build's ffmpeg has no network protocols: yt-dlp's own downloader fetches everything.
    '--downloader', 'native',
    ...(proxy === '' ? [] : ['--proxy', proxy]),
    '--socket-timeout', '30', '--retries', '3', '--fragment-retries', '3', '-N', '4',
    '--no-warnings', '--no-progress', '--color', 'no_color',
  ];
}

// ---- the run -------------------------------------------------------------------------------------------------------

/** The slice of yt-dlp's info dict this reads. */
export interface YtDlpInfo {
  _type?: string;
  entries?: YtDlpInfo[];
  title?: string; id?: string; extractor_key?: string; extractor?: string;
  uploader?: string | null; channel?: string | null;
  duration?: number | null;
  is_live?: boolean | null;
  width?: number | null; height?: number | null; fps?: number | null; ext?: string | null;
  filesize?: number | null; filesize_approx?: number | null;
  requested_formats?: Array<{ filesize?: number | null; filesize_approx?: number | null }>;
}

/** The info of the one video (a playlist's first entry when the address was a list). */
export function oneVideo(info: YtDlpInfo): YtDlpInfo | undefined {
  if (info._type === 'playlist') return info.entries?.find((e) => e !== null && typeof e === 'object');
  return info;
}

/** The size the chosen streams will have, and whether they are separate files to be merged; `undefined` when the site
 *  gives no size. */
export function plannedSize(v: YtDlpInfo): { bytes: number | undefined; merged: boolean } {
  const parts = v.requested_formats !== undefined && v.requested_formats.length > 0 ? v.requested_formats : [v];
  let total = 0;
  for (const f of parts) total += f.filesize ?? f.filesize_approx ?? 0;
  return { bytes: total > 0 ? total : undefined, merged: parts.length > 1 };
}

export interface YtDlpDeps {
  programs: Programs;
  /** The plugin's own temp folder: the helpers' caches live under it, and the finished file goes in it. */
  tmpDir: string;
  /** A folder for this call alone (made here, removed by the caller). */
  workDir: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  freeBytes: (dir: string) => Promise<number>;
  /** The person's own limit (the `maxVideoMB` setting) in bytes; `undefined` is none. */
  videoLimit: number | undefined;
  /** The most the core hands back from a tool at once. */
  handoffLimit: number;
  signIn?: SignInSeam;
  fmtBytes: (n: number) => string;
  /** Test seam: a program that runs yt-dlp as a script (`<launcher> <ytDlp> <args>`), for a fake that is a script. */
  launcher?: string;
}

export type YtDlpOutcome =
  /** The file is in `deps.workDir`. */
  | { kind: 'saved'; file: string; title?: string; uploader?: string; site?: string; durationSec?: number; width?: number; height?: number; fps?: number; ext: string; audioOnly: boolean }
  /** The address isn't one yt-dlp takes (or it has no video): the caller falls back to the page. */
  | { kind: 'not_video' }
  /** It can't be saved, and why, as the model should read it. */
  | { kind: 'stopped'; text: string; failure?: ResolveFailure };

/** Each yt-dlp run is stopped at this, under WebFetch's own 9-minute limit for the whole call. */
export const YT_DLP_RUN_MS = 8 * 60_000;

/** Slack kept free after a download, over the planned size. */
const SLACK_BYTES = 256 * 1024 * 1024;

function failureText(f: ResolveFailure, url: string, signIn: SignInSeam): string {
  let host = url;
  try { host = new URL(url).hostname; } catch { /* the address as it is */ }
  if (f.status === 'auth_required') return signIn.refusedText(host);
  if (f.status === 'unsupported' && f.reason === 'drm_protected') return "it is DRM-protected, which MOSS can't save";
  if (f.status === 'not_found') return "it isn't available (removed, private, or the address is wrong)";
  if (f.status === 'rate_limited') return `${host} refused to hand over the media for now (usually temporary: try again in a few minutes)`;
  return `the video tool said: ${f.message}`;
}

/** Everything yt-dlp said, minus any JSON line, so a video's own title saying "sign in" never reads as an error. */
function diagnostics(r: { stdout: string; stderr: string }): string {
  return `${r.stderr}\n${r.stdout.split('\n').filter((l) => !l.trimStart().startsWith('{')).join('\n')}`;
}

export async function ytDlpFetch(url: string, want: Wanted, d: YtDlpDeps): Promise<YtDlpOutcome> {
  const signIn = d.signIn ?? NOT_AVAILABLE_YET;
  const cache = join(d.tmpDir, 'extract-cache');
  await mkdir(join(cache, 'deno'), { recursive: true, mode: 0o700 });
  await mkdir(join(cache, 'xdg'), { recursive: true, mode: 0o700 });
  await mkdir(d.workDir, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = { ...d.env, DENO_DIR: join(cache, 'deno'), XDG_CACHE_HOME: join(cache, 'xdg') };
  const base = [...baseArgs(d.programs, d.env), ...formatArgs(want)];
  const exec = (args: string[]) => {
    const opts = { env, signal: d.signal, cwd: d.workDir, timeoutMs: YT_DLP_RUN_MS };
    return d.launcher === undefined ? run(d.programs.ytDlp, args, opts) : run(d.launcher, [d.programs.ytDlp, ...args], opts);
  };

  // 1. Ask what it would take, without taking it.
  const info = await exec([...base, '-J', '--', url]);
  if (d.signal.aborted) throw new Error('stopped');
  if (info.code !== 0) {
    const f = classifyYtDlpError(diagnostics(info));
    if (f.status === 'unsupported' && f.reason === 'extractor_unsupported') return { kind: 'not_video' };
    return { kind: 'stopped', text: failureText(f, url, signIn), failure: f };
  }
  let parsed: YtDlpInfo | undefined;
  try { parsed = JSON.parse(info.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '') as YtDlpInfo; } catch { /* below */ }
  if (parsed === undefined) {
    // `!is_live` leaves a live stream out and prints nothing.
    if (/does not pass filter/i.test(info.stderr + info.stdout)) return { kind: 'stopped', text: "it is a live stream, which has no end to save" };
    return { kind: 'not_video' };
  }
  const v = oneVideo(parsed);
  if (v === undefined) return { kind: 'not_video' };
  if (v.is_live === true) return { kind: 'stopped', text: 'it is a live stream, which has no end to save' };

  // 2. Does it fit? Refuse only what would not, with the sizes.
  const { bytes, merged } = plannedSize(v);
  const free = await d.freeBytes(d.tmpDir);
  if (bytes !== undefined) {
    const shape = [v.height ? `${v.height}p` : '', v.fps ? `${Math.round(v.fps)} fps` : ''].filter(Boolean).join(' ');
    const what = `the video${shape === '' ? '' : ` (${shape})`} is about ${d.fmtBytes(bytes)}`;
    const askLess = want.audioOnly === true ? '' : ' Ask for a lower maxHeight, or audioOnly, for something smaller.';
    if (d.videoLimit !== undefined && bytes > d.videoLimit) {
      return { kind: 'stopped', text: `${what}, over the ${d.fmtBytes(d.videoLimit)} limit set in the plugin's settings (Largest video WebFetch saves), so it wasn't saved.${askLess}` };
    }
    if (bytes > d.handoffLimit) {
      return { kind: 'stopped', text: `${what}, more than the ${d.fmtBytes(d.handoffLimit)} MOSS can hand over from one tool call, so it wasn't saved.${askLess}` };
    }
    const need = bytes * (merged ? 2 : 1) + SLACK_BYTES;
    if (free < need) {
      return { kind: 'stopped', text: `${what}, and the temp folder's disk has ${d.fmtBytes(free)} free${merged ? ' (a download needs room for its parts as well as the merged file)' : ''}, so it wasn't downloaded.${askLess}` };
    }
  } else if (free < SLACK_BYTES) {
    return { kind: 'stopped', text: `the temp folder's disk has only ${d.fmtBytes(free)} free, so nothing was downloaded` };
  }

  // 3. Take it. The file's path is what yt-dlp itself says it wrote.
  const out = await exec([...base, '--no-simulate', '--print', 'after_move:filepath', '--restrict-filenames', '-P', d.workDir, '-o', '%(title).60B-%(id).24B.%(ext)s', '--', url]);
  if (d.signal.aborted) throw new Error('stopped');
  if (out.code !== 0) {
    const f = classifyYtDlpError(diagnostics(out));
    return { kind: 'stopped', text: failureText(f, url, signIn), failure: f };
  }
  const file = await producedFile(out.stdout, d.workDir);
  if (file === undefined) return { kind: 'stopped', text: 'the video tool finished but wrote no file' };
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase();
  return {
    kind: 'saved', file, ext, audioOnly: want.audioOnly === true,
    ...(v.title ? { title: v.title } : {}),
    ...((v.uploader ?? v.channel) ? { uploader: (v.uploader ?? v.channel)! } : {}),
    ...((v.extractor_key ?? v.extractor) ? { site: (v.extractor_key ?? v.extractor)! } : {}),
    ...(typeof v.duration === 'number' && v.duration > 0 ? { durationSec: v.duration } : {}),
    ...(want.audioOnly === true ? {} : {
      ...(v.width ? { width: v.width } : {}), ...(v.height ? { height: v.height } : {}), ...(v.fps ? { fps: v.fps } : {}),
    }),
  };
}

/** The finished file: the last path yt-dlp printed that is a file in the work folder, else the largest finished file
 *  there (leftovers of a run are never taken for one). */
async function producedFile(stdout: string, workDir: string): Promise<string | undefined> {
  for (const line of stdout.split('\n').map((l) => l.trim()).filter((l) => l !== '').reverse()) {
    try {
      if ((await stat(line)).isFile()) return line;
    } catch { /* not a file */ }
  }
  let best: { path: string; size: number } | undefined;
  for (const name of await readdir(workDir).catch(() => [] as string[])) {
    if (/\.(part|ytdl|temp)(-Frag\d+)?$|\.f\d+\./.test(name)) continue;
    const path = join(workDir, name);
    const s = await stat(path).catch(() => undefined);
    if (s?.isFile() === true && (best === undefined || s.size > best.size)) best = { path, size: s.size };
  }
  return best?.path;
}

/** Removes a call's work folder (by its exact path). */
export async function removeWork(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
