// The page only knows grants. One channel keeps its own folder lock until all its writes have finished.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, open, readFile, readlink, realpath, unlink } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { PIECE } from "../shared/blobs";
import { CAPS, isOwnFile, JOURNAL, LOCK } from "../shared/project-files";

export type PickedFiles = Pick<FilesApi, "list" | "stat" | "readBytes" | "path" | "writeBegin" | "writeEnd" | "writePiece">;
type Held = { path: string; id: string; token: string };
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;
const identity = async () => ({
  hostname: hostname(), pid: process.pid, started: performance.timeOrigin,
  pidNamespace: process.platform === "linux" ? await readlink("/proc/self/ns/pid").catch(() => undefined) : undefined,
});

async function heldId(path: string): Promise<string | undefined> {
  try {
    const s = await lstat(path, { bigint: true });
    return [s.dev, s.ino, s.mtimeNs, s.size].join("/");
  } catch (e) { if (code(e) === "ENOENT") return undefined; throw e; }
}

// An unknown writer may still be saving, even if its process number is unused here.
async function abandoned(read: () => Promise<string>, local: Awaited<ReturnType<typeof identity>>): Promise<boolean> {
  try {
    const owner = JSON.parse(await read());
    if (owner?.hostname !== local.hostname || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 ||
        !Number.isFinite(owner.started) || !Number.isFinite(owner.boot)) return false;
    if (owner.pidNamespace !== local.pidNamespace || (process.platform === "linux" && !local.pidNamespace)) return false;
    if (owner.pid === local.pid) return owner.started !== local.started;
    try { process.kill(owner.pid, 0); } catch (e) { return code(e) === "ESRCH"; }
  } catch { /* Leave an unreadable lock in place. */ }
  return false;
}

async function claim(token: string, root: string): Promise<Held | undefined> {
  const path = join(root, LOCK), tmp = join(root, `.mochi-${randomUUID()}.tmp`);
  const local = await identity();
  const file = await open(tmp, "wx");
  try {
    try {
      const boot = (await file.stat()).mtimeMs - uptime() * 1000;
      await file.writeFile(JSON.stringify({ ...local, boot }));
      await file.sync();
    } finally { await file.close(); }
    const take = async () => {
      try { await link(tmp, path); } catch (e) {
        if (!["EPERM", "ENOTSUP", "EXDEV", "EMLINK", "ENOSYS", "EOPNOTSUPP"].includes(code(e) ?? "")) throw e;
        await copyFile(tmp, path, constants.COPYFILE_EXCL);
      }
    };
    try { await take(); } catch (e) {
      if (code(e) !== "EEXIST") throw e;
      const previous = await heldId(path);
      const stat = await lstat(path);
      if (!previous || !stat.isFile() || stat.size > 1024 ||
          !await abandoned(() => readFile(path, "utf8"), local) || await heldId(path) !== previous) return undefined;
      await unlink(path);
      try { await take(); } catch (again) { if (code(again) === "EEXIST") return undefined; throw again; }
    }
    const id = await heldId(path);
    if (!id) throw new Error("The project lock disappeared.");
    return { token, path, id };
  } finally { await unlink(tmp).catch(() => {}); }
}

const grant = (value: unknown) => {
  if (typeof value !== "string" || !/^grant:[^/\\]+$/.test(value)) throw new Error("Pick a project folder first.");
  return value;
};

// Opening needs only the engine's read grant, even when the host cannot
// open paths directly. Hash the text itself: two saves can fall within the
// same millisecond. Pictures and sound already have content-derived names.
async function stamp(token: string, files: PickedFiles): Promise<string | null> {
  const lock = token + "/" + LOCK;
  const busy = async () => {
    const stat = await files.stat(lock);
    if (!stat) return false;
    return stat.type !== "file" || stat.size > 1024 || !await abandoned(async () =>
      new TextDecoder().decode(await files.readBytes(lock, { length: 1024 })), await identity());
  };
  if (await busy()) return null;
  const h = createHash("sha256");
  const dirs = [token];
  let total = 0, count = 0;
  while (dirs.length) {
    const dir = dirs.pop()!;
    const entries = await files.list(dir);
    for (const f of entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      const rel = f.path.slice(token.length + 1);
      if (f.type === "dir" && ["assets", "meshes", "deformers", "expressions", "motions"].includes(rel)) dirs.push(f.path);
      if (f.type !== "file" || (rel !== JOURNAL && !isOwnFile(rel))) continue;
      h.update(JSON.stringify([rel, f.size, f.modifiedAt]));
      if (rel.startsWith("assets/")) continue;
      // readFolder and journalAt report the size error before opening these.
      if (rel === JOURNAL) {
        if (f.size > CAPS.project.maxTotalBytes) continue;
      } else {
        total += f.size;
        count++;
        if (count > CAPS.project.maxEntries || f.size > CAPS.project.maxEntryBytes || total > CAPS.project.maxTotalBytes) continue;
      }
      for (let offset = 0; offset < f.size; offset += PIECE) {
        const length = Math.min(PIECE, f.size - offset);
        const part = await files.readBytes(f.path, { offset, length });
        if (part.length !== length) throw new Error("The project changed while opening.");
        h.update(part);
      }
    }
  }
  return await busy() ? null : h.digest("hex");
}

export class ProjectChannel {
  private held?: Held;
  private staged?: { handle: string; path: string; at: number };
  private closed = false;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly files: PickedFiles) {}

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => {});
    return next;
  }

  private async release(): Promise<void> {
    if (this.staged) {
      const { handle } = this.staged;
      this.staged = undefined;
      await this.files.writeEnd!(handle, { commit: false }).catch(() => {});
    }
    const lock = this.held;
    if (lock && await heldId(lock.path) === lock.id) await unlink(lock.path);
    this.held = undefined;
  }

  close(): Promise<void> {
    this.closed = true;
    return this.serial(() => this.release());
  }

  stamp(token: unknown): Promise<string | null> {
    return stamp(grant(token), this.files);
  }

  begin(token: unknown): Promise<boolean | "readOnly"> {
    return this.serial(async () => {
      if (this.closed || this.held) return false;
      const key = grant(token);
      try {
        const root = await realpath(await this.files.path(key));
        // Have the engine confirm the grant's write access before changing anything.
        const probe = await this.files.writeBegin!(key + "/.mochi-" + randomUUID() + ".tmp");
        await this.files.writeEnd!(probe.handle, { commit: false });
        this.held = await claim(key, root);
      } catch (e) {
        if (["EACCES", "EROFS", "EPERM"].includes(code(e) ?? "")) return "readOnly";
        throw e;
      }
      if (this.closed) await this.release();
      return this.held !== undefined;
    });
  }

  end(token: unknown): Promise<void> {
    return this.serial(async () => { if (this.held?.token === token) await this.release(); });
  }

  write<T>(path: string, work: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const lock = this.held;
      if (this.closed || !lock || !path.startsWith(lock.token + "/") || await heldId(lock.path) !== lock.id)
        throw new Error("The project save is no longer active.");
      return work();
    });
  }

  /** Larger members cross the channel in order. Only the final piece
   * publishes the engine's temporary file. Closing the channel aborts it. */
  part(path: string, offset: number, last: boolean, bytes?: Uint8Array): Promise<void> {
    return this.write(path, async () => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (!bytes || !(isOwnFile(rel) || rel === JOURNAL)) throw new Error("Missing project member.");
      if (!this.staged && offset === 0) {
        const { handle } = await this.files.writeBegin!(path, { createDirs: true });
        this.staged = { handle, at: 0, path };
      }
      const part = this.staged;
      if (!part || part.path !== path || offset !== part.at) throw new Error("Missing part of the project file.");
      const { written } = await this.files.writePiece!(part.handle, bytes, offset);
      if (written !== offset + bytes.length) throw new Error("Incomplete project write.");
      part.at = written;
      if (last) {
        this.staged = undefined;
        await this.files.writeEnd!(part.handle, { commit: true });
      }
    });
  }

  remove(path: string): Promise<void> {
    return this.write(path, async () => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (rel !== JOURNAL && !isOwnFile(rel)) throw new Error("That is not a project file.");
      await unlink(await this.files.path(path));
    });
  }
}
