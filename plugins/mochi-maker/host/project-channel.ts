// The page only knows grants. One channel keeps its own folder lock until all its writes have finished.
import { createHash } from "node:crypto";
import { writeLarge } from "@waifucave/moss-plugin-sdk";
import type { FilesApi } from "@waifucave/moss-plugin-sdk";
import { PIECE } from "../shared/blobs";
import { CAPS, isOwnFile, JOURNAL, LOCK, objectFolders, memberName, type Observation } from "../shared/project-files";

export type PickedFiles = Pick<FilesApi, "list" | "stat" | "readBytes" | "folderSave" | "writeBegin" | "writeEnd" | "writePiece">;
type Held = { handle: string; token: string };
const grant = (value: unknown) => {
  if (typeof value !== "string" || !/^grant:[^/\\]+$/.test(value)) throw new Error("Pick a project folder first.");
  return value;
};

// Opening needs only the engine's read grant, even when the host cannot
// open paths directly. Hash the text itself: two saves can fall within the
// same millisecond. Pictures and sound already have content-derived names.
const errorCode = (error: unknown) => (error as { code?: string })?.code;
const unavailable = (error: unknown) => ["unsupported", "not_implemented", "method_not_found"].includes(errorCode(error) ?? "");

async function stamp(token: string, files: PickedFiles, own: boolean): Promise<Observation | null> {
  const fold = process.platform === "win32" || process.platform === "darwin";
  // Older plugin hosts throw on lookup of an unknown member, but support "in".
  let unsupported = !("folderSave" in files);
  const busy = async () => {
    if (own) return false;
    if (!unsupported) {
      try { return (await files.folderSave!(token, { action: "status", name: "mochi" })).busy !== false; }
      catch (e) {
        if (unavailable(e)) unsupported = true;
        else if (errorCode(e) !== "refused") throw e;
      }
    }
    return !!await files.stat(token + "/" + LOCK);
  };
  if (await busy()) return unsupported ? { stamp: "", fold, unsupported } : null;
  let linked: string | undefined;
  const members: string[] = [];
  const h = createHash("sha256");
  const dirs = [token];
  let total = 0, count = 0;
  while (dirs.length) {
    const dir = dirs.pop()!;
    const entries = await files.list(dir);
    for (const f of entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      const rel = memberName(f.path.slice(token.length + 1), fold);
      if (f.type === "symlink" && (isOwnFile(rel) || objectFolders.includes(rel) || rel === JOURNAL)) linked ??= rel;
      if (f.type === "dir" && objectFolders.includes(rel)) dirs.push(f.path);
      if (f.type !== "file" || (rel !== JOURNAL && !isOwnFile(rel))) continue;
      members.push(rel);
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
  for (let i = 0; !unsupported && !linked && i < members.length; i += 128) {
    try { linked = (await files.folderSave!(token, { action: "inspect", members: members.slice(i, i + 128) })).linked; }
    catch (e) {
      // The first engines with folder saves have no optional link inspection.
      if (unavailable(e) || errorCode(e) === "refused") break;
      throw e;
    }
  }
  if (await busy()) return unsupported ? { stamp: "", fold, unsupported } : null;
  return { stamp: h.digest("hex"), fold, ...(linked ? { linked } : {}), unsupported };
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

  stamp(token: unknown, writing: boolean): Promise<Observation | null> {
    const key = grant(token);
    return stamp(key, this.files, writing && this.held?.token === key);
  }

  begin(token: unknown): Promise<boolean | "readOnly" | "unsupported"> {
    return this.serial(async () => {
      if (this.closed || this.held) return false;
      const key = grant(token);
      if (!("folderSave" in this.files) || !this.files.folderSave) return "unsupported";
      try {
        const answer = await this.files.folderSave(key, { action: "begin", name: "mochi" });
        if (answer?.busy) return false;
        if (!answer?.handle) return "unsupported";
        this.held = { token: key, handle: answer.handle };
      } catch (e) {
        if (unavailable(e)) return "unsupported";
        if (["refused", "EACCES", "EROFS", "EPERM"].includes(errorCode(e) ?? "")) return "readOnly";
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

  whole(path: string, expectedHash: string | null, bytes?: Uint8Array): Promise<unknown> {
    return this.write(path, async ({ handle }) => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (!bytes || !(isOwnFile(rel) || rel === JOURNAL)) throw new Error("Missing project member.");
      // The engine puts each piece on the disk before the next: the large piece is far fewer waits than the default.
      return writeLarge(this.files, path, bytes, { createDirs: true, saveHandle: handle, expectedHash, pieceSize: PIECE });
    });
  }

  /** Larger members cross the channel in order. Only the final piece
   * publishes the engine's temporary file. Closing the channel aborts it. */
  part(path: string, offset: number, last: boolean, expectedHash: string | null, bytes?: Uint8Array): Promise<void> {
    return this.write(path, async ({ handle: saveHandle }) => {
      const rel = path.slice(path.indexOf("/") + 1);
      if (!bytes || !(isOwnFile(rel) || rel === JOURNAL)) throw new Error("Missing project member.");
      if (!this.staged && offset === 0) {
        const { handle } = await this.files.writeBegin!(path, { createDirs: true, saveHandle, expectedHash });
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

  preserve(path: string, journalHash: string): Promise<void> {
    return this.write(path, async ({ token, handle }) => {
      if (path !== token + "/" + JOURNAL) throw new Error("Missing journal.");
      await this.files.folderSave!(token, { action: "preserve", handle, journalHash });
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
