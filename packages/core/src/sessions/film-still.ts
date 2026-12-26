// A still picture of a film, made with what the system has and nothing MOSS brings: macOS's own thumbnails, Windows's own, and on Linux
// the film tools a desktop usually has (ffmpeg, or the thumbnailer of its file manager). Without one there is no still, and the film
// stays a file's card. The film is only read; the picture goes into the folder given.
import { existsSync } from "node:fs";
import { constants, copyFile, link, readdir, symlink } from "node:fs/promises";
import { extname, join } from "node:path";

export const isFilmName = (name: string): boolean => /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(name);

/** How long one tool may take. */
const TOOL_MS = 5_000;

async function run(command: string[], env: Record<string, string> = {}): Promise<boolean> {
  try {
    const p = Bun.spawn(command, { env: { ...process.env, ...env }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, timeout: TOOL_MS });
    return (await p.exited) === 0;
  } catch { return false; }
}

/** The person's film as Windows's own Explorer shows it: `Image` is a picture of the film, anything else a file's sign. */
const WINDOWS = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Runtime.WindowsRuntime; "
  + "$as=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1; "
  + "function got($op,$type) { $t=$as.MakeGenericMethod($type).Invoke($null,@($op)); $t.Wait(); $t.Result }; "
  + "[void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]; [void][Windows.Storage.FileProperties.StorageItemThumbnail,Windows.Storage,ContentType=WindowsRuntime]; "
  + "$f=got ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:MOSS_FILM)) ([Windows.Storage.StorageFile]); "
  + "$p=got ($f.GetThumbnailAsync([Windows.Storage.FileProperties.ThumbnailMode]::SingleItem,[uint32]$env:MOSS_SIDE)) ([Windows.Storage.FileProperties.StorageItemThumbnail]); "
  + "if ($null -eq $p -or $p.Type -ne 'Image') { exit 1 }; "
  + "$in=[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($p); $out=[IO.File]::Create($env:MOSS_STILL); $in.CopyTo($out); $out.Close()";

/** The library keeps its copies without their names, and the system's tools go by a film's ending: the same content under one that has it. */
async function named(film: string, name: string, into: string): Promise<string | undefined> {
  if (isFilmName(film)) return film;
  const at = join(into, `film${extname(name).toLowerCase()}`);
  for (const make of [() => link(film, at), () => copyFile(film, at, constants.COPYFILE_FICLONE_FORCE), () => symlink(film, at)]) {
    try { await make(); return at; } catch { /* the next way */ }
  }
  return undefined;
}

/** A picture of the film at `path`, called `name`, in the empty folder `into`, about `side` at its longest; none when the system can't make
 *  one. Never throws. */
export async function filmStill(path: string, name: string, into: string, side: number): Promise<string | undefined> {
  const film = await named(path, name, into);
  if (film === undefined) return undefined;
  const to = join(into, "still.png");
  if (process.platform === "darwin") {
    // (It names the picture after the film.)
    if (!(await run(["/usr/bin/qlmanage", "-t", "-s", String(side), "-o", into, film]))) return undefined;
    const made = (await readdir(into).catch(() => [] as string[])).find((n) => n.endsWith(".png"));
    return made === undefined ? undefined : join(into, made);
  }
  if (process.platform === "win32") {
    const shell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return (await run([shell, "-NoProfile", "-NonInteractive", "-Command", WINDOWS], { MOSS_FILM: film, MOSS_STILL: to, MOSS_SIDE: String(side) })) && existsSync(to) ? to : undefined;
  }
  const ffmpeg = Bun.which("ffmpeg"), nailer = Bun.which("ffmpegthumbnailer"), totem = Bun.which("totem-video-thumbnailer");
  const tries: string[][] = [
    // A second in, where a film no longer begins black; one that is shorter from its beginning.
    ...(ffmpeg === null ? [] : ["1", "0"].map((at) => [ffmpeg, "-v", "error", "-nostdin", "-ss", at, "-i", film, "-frames:v", "1", "-vf", `scale=${side}:${side}:force_original_aspect_ratio=decrease`, "-y", to])),
    ...(nailer === null ? [] : [[nailer, "-i", film, "-o", to, "-s", String(side)]]),
    ...(totem === null ? [] : [[totem, "-s", String(side), film, to]]),
  ];
  for (const command of tries) if ((await run(command)) && existsSync(to)) return to;
  return undefined;
}
