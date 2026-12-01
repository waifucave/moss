// A FAKE HOLDER for the mount link (`@waifucave/moss-protocol`'s `mount.ts`): the engine's side of the contract over a
// plain local folder, with no fence, judge or grant, so lane FS's helpers can be built and tested against it (on CI
// runners) before the engine's real side lands. It answers every request the contract names, in its shapes, with its
// error mapping and deadline; it checks the hello's token, not the peer's process id (the real engine checks both).
//
//   bun packages/core/src/mount/fake-holder.ts --socket <path> --root <folder> [--read-only] [--delay-ms N] [--silent-after N]
//
// The token is the first line of its stdin (64 hex characters), as the engine hands it to a helper. `--delay-ms` delays
// every answer (a slow link); `--silent-after N` stops answering after N requests (a silent link: the helper's own
// deadline must then answer the kernel). It never runs on a developer's computer for the mount work: CI only.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, open, readdir, readlink, rename, rmdir, stat, symlink, truncate, unlink, utimes, chmod } from "node:fs/promises";
import type { Stats } from "node:fs";
import { join } from "node:path";
import { encodeLine, LineDecoder, MOUNT_CACHE, MOUNT_DEADLINE, MOUNT_IO_MAX, MOUNT_METHODS, MOUNT_PROTOCOL, MOUNT_READDIR_MAX, MountPath, type MountAttr, type MountErrno, type MountMethod } from "@waifucave/moss-protocol";

export interface FakeHolderOptions {
  root: string;
  token: string;
  computer?: string;
  readOnly?: boolean;
  /** A secret that keys the file ids (a real holder keeps one per computer). */
  idKey?: Buffer;
}

/** A refusal in the contract's shape. */
export class MountRefusal extends Error {
  constructor(readonly errno: MountErrno, message: string) { super(message); }
}

const ERRNO_OF_NODE: Readonly<Record<string, MountErrno>> = {
  ENOENT: "ENOENT", EEXIST: "EEXIST", EACCES: "EACCES", EPERM: "EPERM", EROFS: "EROFS", ENOTDIR: "ENOTDIR", EISDIR: "EISDIR",
  ENOTEMPTY: "ENOTEMPTY", EINVAL: "EINVAL", EFBIG: "EFBIG", EXDEV: "EXDEV", ENOSPC: "ENOSPC", ENAMETOOLONG: "ENAMETOOLONG", ELOOP: "ELOOP",
};

/** The engine's half of one mount over a local folder: `handle(method, params)` answers one request. */
export class FakeHolder {
  #hello = false;
  readonly #idKey: Buffer;
  constructor(readonly o: FakeHolderOptions) { this.#idKey = o.idKey ?? randomBytes(32); }

  /** A file's id: keyed by the holder's secret over its device and inode (no raw inode crosses), 63 bits, never 0. */
  idOf(st: Stats): string {
    const h = createHash("sha256").update(this.#idKey).update(`${st.dev}:${st.ino}`).digest();
    const v = h.readBigUInt64BE(0) & 0x7fff_ffff_ffff_ffffn;
    return (v === 0n ? 1n : v).toString();
  }

  attrOf(st: Stats): MountAttr {
    const type = st.isDirectory() ? "dir" : st.isSymbolicLink() ? "symlink" : "file";
    const mode = type === "dir" ? 0o755 : type === "symlink" ? 0o777 : (st.mode & 0o111) !== 0 ? 0o755 : 0o644;
    return { id: this.idOf(st), type, size: type === "dir" ? 0 : st.size, mode, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, nlink: 1 };
  }

  #at(path: string): string {
    const p = MountPath.safeParse(path);
    if (!p.success) throw new MountRefusal("EINVAL", "not a mount path");
    return path === "" ? this.o.root : join(this.o.root, ...path.split("/"));
  }

  #writable(): void {
    if (this.o.readOnly) throw new MountRefusal("EROFS", "no write grant for this mount");
  }

  async handle(method: string, params: unknown): Promise<unknown> {
    const spec = (MOUNT_METHODS as Record<string, { params: { safeParse(v: unknown): { success: boolean; data?: unknown } } }>)[method];
    if (spec === undefined) throw new MountRefusal("ENOTSUP", `no such request: ${method}`);
    const parsed = spec.params.safeParse(params);
    if (!parsed.success) throw new MountRefusal("EINVAL", `${method}: params don't fit the contract`);
    const p = parsed.data as Record<string, any>;
    if (method !== "mount.hello" && !this.#hello) throw new MountRefusal("EACCES", "hello first");
    try {
      return await this.#run(method as MountMethod, p);
    } catch (e) {
      if (e instanceof MountRefusal) throw e;
      const code = (e as { code?: string }).code;
      throw new MountRefusal((code && ERRNO_OF_NODE[code]) || "EIO", `${method} failed`);
    }
  }

  async #run(method: MountMethod, p: Record<string, any>): Promise<unknown> {
    switch (method) {
      case "mount.hello": {
        const { protocol, token } = p as { protocol: { major: number }; token: string };
        if (protocol.major !== MOUNT_PROTOCOL.major) throw new MountRefusal("ENOTSUP", "another mount protocol");
        const a = Buffer.from(token), b = Buffer.from(this.o.token);
        if (a.length !== b.length || !timingSafeEqual(a, b)) throw new MountRefusal("EACCES", "not the helper this mount was made for");
        this.#hello = true;
        return {
          mountId: "fake-mount-0001", computer: this.o.computer ?? "Fake", writable: this.o.readOnly !== true,
          deadlineMs: MOUNT_DEADLINE.engineMs, ioMax: MOUNT_IO_MAX,
          cache: { attrTtlMs: MOUNT_CACHE.attrTtlMs, entryTtlMs: MOUNT_CACHE.entryTtlMs, negativeTtlMs: MOUNT_CACHE.negativeTtlMs },
        };
      }
      case "mount.getattr": {
        try { return { attr: this.attrOf(await lstat(this.#at(p["path"]))) }; } catch (e) { if ((e as { code?: string }).code === "ENOENT") return { attr: null }; throw e; }
      }
      case "mount.readdir": {
        const { path, cookie, limit } = p as { path: string; cookie?: string; limit?: number };
        const dir = this.#at(path);
        const names = (await readdir(dir)).sort();
        const from = cookie === undefined ? 0 : Number(cookie);
        if (!Number.isInteger(from) || from < 0) throw new MountRefusal("EINVAL", "not a cookie of this folder");
        const page = names.slice(from, from + (limit ?? MOUNT_READDIR_MAX));
        const entries = [];
        for (const name of page) { try { entries.push({ name, attr: this.attrOf(await lstat(join(dir, name))) }); } catch { /* gone meanwhile */ } }
        const next = from + page.length;
        return next < names.length ? { entries, cookie: String(next) } : { entries };
      }
      case "mount.read": {
        const { path, offset, length } = p as { path: string; offset: number; length: number };
        const f = await open(this.#at(path), "r");
        try {
          const st = await f.stat();
          if (st.isDirectory()) throw new MountRefusal("EISDIR", "a folder");
          const buf = Buffer.alloc(Math.max(0, Math.min(length, st.size - offset)));
          const { bytesRead } = buf.length === 0 ? { bytesRead: 0 } : await f.read(buf, 0, buf.length, offset);
          return { data: buf.subarray(0, bytesRead).toString("base64"), eof: offset + bytesRead >= st.size };
        } finally { await f.close(); }
      }
      case "mount.write": {
        this.#writable();
        const { path, offset, data } = p as { path: string; offset: number; data: string };
        const bytes = Buffer.from(data, "base64");
        if (bytes.length > MOUNT_IO_MAX) throw new MountRefusal("EFBIG", "a write carries at most ioMax bytes");
        const f = await open(this.#at(path), "r+");
        try { await f.write(bytes, 0, bytes.length, offset); await f.datasync(); return { attr: this.attrOf(await f.stat()) }; } finally { await f.close(); }
      }
      case "mount.create": {
        this.#writable();
        const { path, exclusive, executable } = p as { path: string; exclusive: boolean; executable?: boolean };
        const f = await open(this.#at(path), exclusive ? "wx" : "a", executable ? 0o755 : 0o644);
        try { return { attr: this.attrOf(await f.stat()) }; } finally { await f.close(); }
      }
      case "mount.mkdir": {
        this.#writable();
        await mkdir(this.#at(p["path"]));
        return { attr: this.attrOf(await lstat(this.#at(p["path"]))) };
      }
      case "mount.unlink": {
        this.#writable();
        const at = this.#at(p["path"]);
        if ((await lstat(at)).isDirectory()) throw new MountRefusal("EISDIR", "a folder");
        await unlink(at);
        return { ok: true };
      }
      case "mount.rmdir": { this.#writable(); await rmdir(this.#at(p["path"])); return { ok: true }; }
      case "mount.rename": {
        this.#writable();
        const { from, to, noReplace } = p as { from: string; to: string; noReplace?: boolean };
        if (noReplace) { try { await lstat(this.#at(to)); throw new MountRefusal("EEXIST", "the name is taken"); } catch (e) { if (e instanceof MountRefusal) throw e; } }
        await rename(this.#at(from), this.#at(to));
        return { ok: true };
      }
      case "mount.setattr": {
        this.#writable();
        const { path, size, mtimeMs, atimeMs, executable } = p as { path: string; size?: number; mtimeMs?: number; atimeMs?: number; executable?: boolean };
        const at = this.#at(path);
        if (size !== undefined) await truncate(at, size);
        if (executable !== undefined) await chmod(at, executable ? 0o755 : 0o644);
        if (mtimeMs !== undefined || atimeMs !== undefined) {
          const st = await stat(at);
          await utimes(at, (atimeMs ?? st.atimeMs) / 1000, (mtimeMs ?? st.mtimeMs) / 1000);
        }
        return { attr: this.attrOf(await lstat(at)) };
      }
      case "mount.symlink": {
        this.#writable();
        const { path, target } = p as { path: string; target: string };
        await symlink(target, this.#at(path));
        return { attr: this.attrOf(await lstat(this.#at(path))) };
      }
      case "mount.readlink": return { target: await readlink(this.#at(p["path"])) };
      case "mount.fsync": return { ok: true };
    }
    throw new MountRefusal("ENOTSUP", "no such request");
  }
}

/** Serves one helper on a Unix socket: one connection, NDJSON JSON-RPC; `delayMs` per answer, silent after `silentAfter`. */
export function serveFakeHolder(o: FakeHolderOptions & { socket: string; delayMs?: number; silentAfter?: number }): { stop(): void } {
  const holder = new FakeHolder(o);
  let taken = false;
  let answered = 0;
  const server = Bun.listen<{ decoder: LineDecoder }>({
    unix: o.socket,
    socket: {
      open(s) { if (taken) { s.end(); return; } taken = true; s.data = { decoder: new LineDecoder() }; },
      async data(s, chunk) {
        for (const line of s.data.decoder.push(chunk)) {
          let msg: { id?: number | string; method?: string; params?: unknown };
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.id === undefined || typeof msg.method !== "string") continue;
          if (o.silentAfter !== undefined && answered >= o.silentAfter) continue;
          answered++;
          let reply: unknown;
          try { reply = { jsonrpc: "2.0", id: msg.id, result: await holder.handle(msg.method, msg.params) }; }
          catch (e) {
            const r = e instanceof MountRefusal ? e : new MountRefusal("EIO", "failed");
            reply = { jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: r.message, data: { errno: r.errno, message: r.message } } };
          }
          if (o.delayMs) await Bun.sleep(o.delayMs);
          s.write(encodeLine(reply));
        }
      },
    },
  });
  return { stop: () => server.stop(true) };
}

if (import.meta.main) {
  const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const socket = arg("--socket"), root = arg("--root");
  if (!socket || !root) { console.error("usage: fake-holder.ts --socket <path> --root <folder> [--read-only] [--delay-ms N] [--silent-after N]"); process.exit(2); }
  const token = ((await new Response(Bun.stdin.stream()).text()).split("\n")[0] ?? "").trim();
  const delay = arg("--delay-ms"), silent = arg("--silent-after");
  serveFakeHolder({ socket, root, token, readOnly: process.argv.includes("--read-only"), ...(delay ? { delayMs: Number(delay) } : {}), ...(silent ? { silentAfter: Number(silent) } : {}) });
  console.log(`fake holder: ${socket} over ${root}`);
}
