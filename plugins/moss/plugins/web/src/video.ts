// WebFetch's video half: a known video site's address, or a page that shows a video its tags didn't hand over, is given
// to the engine in `extract/` (yt-dlp, run through the `programs()` seam), and WeChat Channels to its own resolver.
// Whatever it saves is moved into the plugin's temp folder and handed back like any other saved file.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { TOOL_FILE_MAX_BYTES } from "@waifucave/moss-plugin-sdk";
import { fileDuration, fmtBytes, kindOf, type MediaCtx, type Saved } from "./media";
import { programs as stagedPrograms, type Programs } from "./extract/programs";
import { NOT_AVAILABLE_YET, type SignInSeam } from "./extract/seam";
import { removeWork, ytDlpFetch, type Wanted } from "./extract/resolve/ytdlp";
import { WeChatHeadlessResolver } from "./extract/resolve/wechat";

export type { Wanted } from "./extract/resolve/ytdlp";

export interface VideoOptions {
  programs?: () => Programs | undefined;
  signIn?: SignInSeam;
  env?: NodeJS.ProcessEnv;
  /** Test seam: runs yt-dlp as a script through this program. */
  interpreter?: string;
}

export const NOT_INSTALLED = "The video tools aren't installed in this build yet, so no video was saved from this address.";

export type VideoResult =
  | { kind: "saved"; saved: Saved; title?: string; uploader?: string; site?: string }
  /** The address isn't a video yt-dlp takes. */
  | { kind: "not_video" }
  /** This build has no video tools. */
  | { kind: "unavailable" }
  | { kind: "stopped"; text: string };

/** Moves a finished file into the temp folder, where a tool hands files back from, and describes it. */
async function adopt(ctx: MediaCtx, file: string, url: string, over: { durationSec?: number; detail?: string; kind?: "video" | "audio" }): Promise<Saved | { stopped: string }> {
  const size = (await stat(file)).size;
  if (size > TOOL_FILE_MAX_BYTES) return { stopped: `the file came to ${fmtBytes(size)}, more than the ${fmtBytes(TOOL_FILE_MAX_BYTES)} MOSS can hand over from one tool call, so it wasn't kept. Ask for a lower maxHeight, or audioOnly.` };
  if (ctx.videoLimit !== undefined && size > ctx.videoLimit) return { stopped: `the file came to ${fmtBytes(size)}, over the ${fmtBytes(ctx.videoLimit)} limit set in the plugin's settings (Largest video WebFetch saves), so it wasn't kept.` };
  const dest = join(ctx.tmpDir, `${randomUUID().slice(0, 8)}-${basename(file)}`);
  await rename(file, dest);
  ctx.written.add(dest);
  const ext = dest.slice(dest.lastIndexOf(".") + 1).toLowerCase();
  const k = kindOf("", `https://x.invalid/f.${ext}`);
  const kind = over.kind ?? (k?.kind === "audio" ? "audio" : "video");
  const type = k?.type ?? (kind === "audio" ? "audio/mpeg" : "video/mp4");
  const durationSec = over.durationSec ?? (await fileDuration(dest));
  return {
    link: { type: "resource_link", uri: pathToFileURL(dest).href, name: basename(dest), mimeType: type },
    kind: kind === "audio" ? "audio" : "video", type, bytes: size, ...(durationSec === undefined ? {} : { durationSec }), ...(over.detail === undefined ? {} : { detail: over.detail }), url,
  };
}

/** The address through yt-dlp (`programs()` answering). */
export async function viaYtDlp(ctx: MediaCtx, url: string, want: Wanted, o: VideoOptions): Promise<VideoResult> {
  const p = (o.programs ?? stagedPrograms)();
  if (p === undefined) return { kind: "unavailable" };
  const workDir = join(ctx.tmpDir, `ytdlp-${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(ctx.tmpDir, { recursive: true });
    const out = await ytDlpFetch(url, want, {
      programs: p, tmpDir: ctx.tmpDir, workDir, env: o.env ?? process.env, signal: ctx.signal, freeBytes: ctx.freeBytes,
      videoLimit: ctx.videoLimit, handoffLimit: TOOL_FILE_MAX_BYTES, ...(o.signIn === undefined ? {} : { signIn: o.signIn }), fmtBytes,
      ...(o.interpreter === undefined ? {} : { launcher: o.interpreter }),
    });
    if (out.kind === "not_video") return out;
    if (out.kind === "stopped") return { kind: "stopped", text: out.text };
    const detail = [out.height !== undefined ? `${out.height}p` : "", out.fps !== undefined ? `${Math.round(out.fps)} fps` : ""].filter(Boolean).join(" ");
    const saved = await adopt(ctx, out.file, url, { ...(out.durationSec === undefined ? {} : { durationSec: out.durationSec }), ...(detail === "" ? {} : { detail }), kind: out.audioOnly ? "audio" : "video" });
    if ("stopped" in saved) return { kind: "stopped", text: saved.stopped };
    return { kind: "saved", saved, ...(out.title === undefined ? {} : { title: out.title }), ...(out.uploader === undefined ? {} : { uploader: out.uploader }), ...(out.site === undefined ? {} : { site: out.site }) };
  } finally {
    await removeWork(workDir);
  }
}

/** A WeChat Channels share link through the engine's own resolver (which needs the person's sign-in, not yet usable). */
export async function viaWeChat(ctx: MediaCtx, url: string, o: VideoOptions): Promise<VideoResult> {
  const workDir = join(ctx.tmpDir, `wechat-${randomUUID().slice(0, 8)}`);
  try {
    await mkdir(workDir, { recursive: true, mode: 0o700 });
    const r = await new WeChatHeadlessResolver((o.signIn ?? NOT_AVAILABLE_YET).wechat).resolve(url, {
      workDir, fetch: ctx.fetch, signal: ctx.signal, duration: fileDuration,
    });
    if (r.status !== "ok") return { kind: "stopped", text: r.message };
    const saved = await adopt(ctx, r.filePath, url, r.duration > 0 ? { durationSec: r.duration } : {});
    if ("stopped" in saved) return { kind: "stopped", text: saved.stopped };
    return { kind: "saved", saved, ...(r.title === "" ? {} : { title: r.title }), site: "WeChat Channels" };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
