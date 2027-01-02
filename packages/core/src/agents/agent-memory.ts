// What MOSS's own coding agent keeps of a session on the computer it runs on: its transcript and the files beside it
// (`<store>/projects/<key>/<session>…`), and its temp folder (its scratch, its background commands' output). A moved session's
// are read here and put where the runtime looks for them there, under the new folder's own keys (it opens a saved session by
// its folder's key first). Never the lease beside a transcript, which is the running process's.
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { storeProjectsDir } from "../agent/paths";
import { projectKeysForStart } from "../runtime-sdk/project-keys";
import { sessionTempUnder, tempPlacesOf } from "../runtime-sdk/session-temp";

export interface MemoryFile { /** `store/…`, `scratch/…` or `tasks/…`, with `/`. */ rel: string; path: string; size: number; mode: number }
export interface AgentMemoryDirs { projects: string; /** The folder the runtime keeps its sessions' temp folders under. */ temp: string }

const SID = /^[A-Za-z0-9_-]{8,128}$/;

/** Where the runtime keeps them on this computer. */
export async function agentMemoryDirs(mossHome: string): Promise<AgentMemoryDirs> {
  const temp = await realpath(process.env.MOSS_TMPDIR || (process.platform === "win32" ? join(process.env.LOCALAPPDATA ?? "", "Temp") : "/tmp"));
  return { projects: storeProjectsDir(mossHome), temp };
}

async function* walk(dir: string, rel: string): AsyncGenerator<MemoryFile> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, e.name);
    if (e.isDirectory()) yield* walk(path, `${rel}/${e.name}`);
    else if (e.isFile()) { const st = await lstat(path); yield { rel: `${rel}/${e.name}`, path, size: st.size, mode: st.mode & 0o700 }; }
  }
}

/** A session's files, wherever they lie; `spoke`: it has a transcript. */
export async function memoryOf(dirs: AgentMemoryDirs, sid: string): Promise<{ files: MemoryFile[]; spoke: boolean }> {
  if (!SID.test(sid)) return { files: [], spoke: false };
  const files: MemoryFile[] = [];
  for (const key of await readdir(dirs.projects).catch(() => [] as string[])) {
    const at = join(dirs.projects, key);
    if (await lstat(join(at, `${sid}.jsonl`)).then((s) => !s.isFile(), () => true)) continue;
    for (const name of await readdir(at)) {
      if (name === sid) { for await (const f of walk(join(at, name), `store/${name}`)) files.push(f); continue; }
      if (!name.startsWith(`${sid}.`) || !/\.(jsonl|json)$/.test(name)) continue;
      const st = await lstat(join(at, name));
      if (st.isFile()) files.push({ rel: `store/${name}`, path: join(at, name), size: st.size, mode: 0o600 });
    }
    break;
  }
  const spoke = files.length > 0;
  // (Every project's folder is asked. What the session's newer folder has goes before the same file in one an older MOSS left.)
  const newer = new Set<string>();
  for (const { top, name } of tempPlacesOf(sessionTempUnder(dirs.temp, "any", sid), sid)) {
    const here: MemoryFile[] = [];
    for (const key of await readdir(top).catch(() => [] as string[])) {
      for await (const f of walk(join(top, key, name, "scratchpad"), "scratch")) here.push(f);
      for await (const f of walk(join(top, key, name, "tasks"), "tasks")) here.push(f);
    }
    files.push(...here.filter((f) => !newer.has(f.rel)));
    for (const f of here) newer.add(f.rel);
  }
  return { files, spoke };
}

/** Its scratch folder for a session in `root`. */
export const scratchIn = async (dirs: AgentMemoryDirs, root: string, sid: string): Promise<string> => join(sessionTempUnder(dirs.temp, (await projectKeysForStart(root)).tempProjectKey, sid), "scratchpad");

export type FolderKeys = Awaited<ReturnType<typeof projectKeysForStart>>;
export const keysOf = (root: string): Promise<FolderKeys> => projectKeysForStart(root);

/** Where one of them goes for a session that works in the folder with these keys; its own folder is made. Undefined for a name that is none of them. */
export async function memoryPlace(dirs: AgentMemoryDirs, keys: FolderKeys, sid: string, rel: string): Promise<string | undefined> {
  const [what, ...rest] = rel.split("/");
  if (!SID.test(sid) || rest.length === 0 || rest.some((s) => s === "" || s === "." || s === ".." || /[\\\u0000-\u001f:]/.test(s))) return undefined;
  let dir: string;
  if (what === "store" && (rest[0] === sid || (rest.length === 1 && rest[0]!.startsWith(`${sid}.`) && /\.(jsonl|json)$/.test(rest[0]!)))) dir = join(dirs.projects, keys.transcriptProjectKey);
  else if (what === "scratch" || what === "tasks") dir = join(sessionTempUnder(dirs.temp, keys.tempProjectKey, sid), what === "scratch" ? "scratchpad" : "tasks");
  else return undefined;
  const path = join(dir, ...rest);
  await mkdir(path.slice(0, path.lastIndexOf(sep)), { recursive: true, mode: 0o700 });
  return path;
}
