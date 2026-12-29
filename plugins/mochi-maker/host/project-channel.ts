// The page only knows grants. One channel keeps its own folder lock until all its writes have finished.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, link, lstat, open, readFile, readdir, readlink, realpath, unlink } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { isOwnFile, JOURNAL, LOCK } from "../shared/project-files";

export type PickedFiles = Pick<FilesApi, "path" | "writeBegin" | "writeEnd" | "writePiece">;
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
async function abandoned(path: string, local: Awaited<ReturnType<typeof identity>>): Promise<boolean> {
  try {
    const s = await lstat(path);
    if (!s.isFile() || s.size > 1024) return false;
    const owner = JSON.parse(await readFile(path, "utf8"));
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
      if (!previous || !await abandoned(path, local) || await heldId(path) !== previous) return undefined;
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

// Include the identity of every project member. Even a complete save between
// the two observations changes the identity of a replaced file.
async function stamp(root: string): Promise<string | null> {
  const lock = join(root, LOCK);
  const busy = async () => (await heldId(lock)) !== undefined && !await abandoned(lock, await identity());
  if (await busy()) return null;
  const h = createHash("sha256");
  for (const dir of ["", "assets", "meshes", "deformers", "expressions", "motions"]) {
    const names = await readdir(join(root, dir)).catch((e) => { if (dir && code(e) === "ENOENT") return []; throw e; });
    for (const name of names.sort()) {
      const rel = dir ? dir + "/" + name : name;
      if (rel === JOURNAL || isOwnFile(rel)) h.update(JSON.stringify([rel, await heldId(join(root, rel))]));
    }
  }
  return await busy() ? null : h.digest("hex");
}

export class ProjectChannel {
  private held?: Held;
  private closed = false;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly files: PickedFiles) {}

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => {});
    return next;
  }

  private async release(): Promise<void> {
    const lock = this.held;
    if (lock && await heldId(lock.path) === lock.id) await unlink(lock.path);
    this.held = undefined;
  }

  close(): Promise<void> {
    this.closed = true;
    return this.serial(() => this.release());
  }

  stamp(token: unknown): Promise<string | null> {
    return this.files.path(grant(token)).then(stamp);
  }

  begin(token: unknown): Promise<boolean> {
    return this.serial(async () => {
      if (this.closed || this.held) return false;
      const key = grant(token), root = await realpath(await this.files.path(key));
      // Have the engine confirm the grant's write access before changing anything.
      const probe = await this.files.writeBegin!(key + "/" + JOURNAL);
      await this.files.writeEnd!(probe.handle, { commit: false });
      this.held = await claim(key, root);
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

  remove(path: string): Promise<void> {
    return this.write(path, async () => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (rel !== JOURNAL && !isOwnFile(rel)) throw new Error("That is not a project file.");
      await unlink(await this.files.path(path));
    });
  }
}
