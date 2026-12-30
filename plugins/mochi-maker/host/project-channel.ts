// The page only knows grants. One channel keeps its own folder lock until all its writes have finished.
import { createHash } from "node:crypto";
import { writeLarge } from "@waifucave/moss-plugin-sdk";
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { PIECE } from "../shared/blobs";
import { CAPS, isOwnFile, JOURNAL, LOCK } from "../shared/project-files";

export type PickedFiles = Pick<FilesApi, "list" | "stat" | "readBytes" | "folderSave" | "writeBegin" | "writeEnd" | "writePiece">;
type Held = { handle: string; token: string };
const grant = (value: unknown) => {
  if (typeof value !== "string" || !/^grant:[^/\\]+$/.test(value)) throw new Error("Pick a project folder first.");
  return value;
};

// Opening needs only the engine's read grant, even when the host cannot
// open paths directly. Hash the text itself: two saves can fall within the
// same millisecond. Pictures and sound already have content-derived names.
async function stamp(token: string, files: PickedFiles): Promise<string | null> {
  const busy = async () => {
    if (!await files.stat(token + "/" + LOCK)) return false;
    if (typeof files.folderSave !== "function") return true;
    return (await files.folderSave(token, { action: "status", name: "mochi" })).busy !== false;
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
    this.held = undefined;
    if (lock) await this.files.folderSave!(lock.token, { action: "release", handle: lock.handle });
  }

  close(): Promise<void> {
    this.closed = true;
    return this.serial(() => this.release());
  }

  stamp(token: unknown): Promise<string | null> {
    return stamp(grant(token), this.files);
  }

  begin(token: unknown): Promise<boolean | "readOnly" | "unsupported"> {
    return this.serial(async () => {
      if (this.closed || this.held) return false;
      const key = grant(token);
      if (typeof this.files.folderSave !== "function") return "unsupported";
      try {
        const answer = await this.files.folderSave(key, { action: "begin", name: "mochi" });
        if (answer?.busy) return false;
        if (!answer?.handle) return "unsupported";
        this.held = { token: key, handle: answer.handle };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (/unknown.*(api|call)|not served|unsupported|folderSave/i.test(message)) return "unsupported";
        if (/EACCES|EPERM|EROFS|permission denied|read.only|not to save/i.test(message) ||
            ["EACCES", "EROFS", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) return "readOnly";
        throw e;
      }
      if (this.closed) await this.release();
      return this.held !== undefined;
    });
  }

  end(token: unknown): Promise<void> {
    return this.serial(async () => { if (this.held?.token === token) await this.release(); });
  }

  private write<T>(path: string, work: (lock: Held) => Promise<T>): Promise<T> {
    return this.serial(async () => {
      const lock = this.held;
      if (this.closed || !lock || !path.startsWith(lock.token + "/"))
        throw new Error("The project save is no longer active.");
      return work(lock);
    });
  }

  whole(path: string, bytes?: Uint8Array): Promise<unknown> {
    return this.write(path, async ({ handle }) => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (!bytes || !(isOwnFile(rel) || rel === JOURNAL)) throw new Error("Missing project member.");
      return writeLarge(this.files, path, bytes, { createDirs: true, saveHandle: handle });
    });
  }

  /** Larger members cross the channel in order. Only the final piece
   * publishes the engine's temporary file. Closing the channel aborts it. */
  part(path: string, offset: number, last: boolean, bytes?: Uint8Array): Promise<void> {
    return this.write(path, async ({ handle: saveHandle }) => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (!bytes || !(isOwnFile(rel) || rel === JOURNAL)) throw new Error("Missing project member.");
      if (!this.staged && offset === 0) {
        const { handle } = await this.files.writeBegin!(path, { createDirs: true, saveHandle });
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

  remove(path: string, journalHash: string): Promise<void> {
    return this.write(path, async ({ token, handle }) => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (rel !== JOURNAL && !isOwnFile(rel)) throw new Error("That is not a project file.");
      await this.files.folderSave!(token, rel === JOURNAL
        ? { action: "finish", handle, journalHash }
        : { action: "remove", handle, journalHash, member: rel });
    });
  }
}
