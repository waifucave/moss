// A phone's end of `files.phone` for tests: a folder in memory that answers the eight calls as the phone's app does (its own rows are in
// `native/phone-core`), on the in-memory link.
import { PHONE_FILES_LABEL, PHONE_FILES_LIST_MAX, type PhoneFileEntry } from "@waifucave/moss-protocol";
import type { LinkStream, LinkTransport } from "../../src/contracts/link-transport";

const enc = new TextEncoder(), dec = new TextDecoder();
class Refused extends Error { constructor(readonly code: string, message: string) { super(message); } }

export class PhoneFolder {
  readonly files = new Map<string, { bytes: Uint8Array; at: number }>();
  readonly dirs = new Set<string>();
  readonly uploads = new Map<string, Uint8Array>();
  /** Every call it was asked, by method. */
  readonly asked: string[] = [];
  /** MOSS is open on the phone and its app serves the folder. */
  serving = true;
  /** After this many more uploads the stream breaks once. */
  breakAfter: number | undefined;
  #clock = 1_000;
  #open: LinkStream | undefined;

  constructor(transport: Pick<LinkTransport, "onStream">) {
    transport.onStream(PHONE_FILES_LABEL, (stream) => {
      if (!this.serving) return stream.abort("a phone serves no such stream");
      this.#open = stream;
      const say = (m: unknown) => { void stream.write(enc.encode(JSON.stringify(m))).catch(() => {}); };
      say({ ev: "ready", v: 1 });
      stream.onData((bytes) => {
        const { id, method, params } = JSON.parse(dec.decode(bytes)) as { id: number; method: string; params: Record<string, never> };
        this.asked.push(method);
        if (method === "files.upload" && this.breakAfter !== undefined && this.breakAfter-- <= 0) { this.breakAfter = undefined; return stream.abort("the link dropped"); }
        try { say({ id, ok: true, value: this.#serve(method, params) }); } catch (e) {
          say({ id, ok: false, error: { code: e instanceof Refused ? e.code : "failed", message: e instanceof Error ? e.message : String(e) } });
        }
      });
    });
  }

  put(path: string, text: string | Uint8Array): void {
    this.#folders(path);
    this.files.set(path, { bytes: typeof text === "string" ? enc.encode(text) : text, at: ++this.#clock });
  }
  text(path: string): string | undefined { const f = this.files.get(path); return f === undefined ? undefined : dec.decode(f.bytes); }
  hangUp(): void { this.#open?.abort("gone"); }

  #folders(path: string): void { const parts = path.split("/").slice(0, -1); parts.forEach((_, i) => this.dirs.add(parts.slice(0, i + 1).join("/"))); }
  #entry(path: string): PhoneFileEntry | null {
    const f = this.files.get(path);
    if (f !== undefined) return { path, type: "file", size: f.bytes.length, modifiedAt: f.at };
    return path === "" || this.dirs.has(path) ? { path, type: "dir", size: 0, modifiedAt: 1 } : null;
  }
  #inside(path: unknown): string {
    if (typeof path !== "string" || (path !== "" && path.split("/").some((p) => p === "" || p === "." || p === "..")) || path.includes("\\")) throw new Refused("outside", `${String(path)} isn't in the MOSS folder`);
    return path;
  }

  #serve(method: string, p: Record<string, unknown>): unknown {
    switch (method) {
      case "files.stat": return { entry: this.#entry(this.#inside(p.path)) };
      case "files.list": {
        const at = this.#inside(p.path), pre = at === "" ? "" : `${at}/`;
        if (this.#entry(at)?.type !== "dir") throw new Refused("not_found", `${at} isn't a folder`);
        const names = [...this.files.keys(), ...this.dirs].filter((k) => k.startsWith(pre) && k !== at && !k.slice(pre.length).includes("/")).sort().filter((k) => p.after === undefined || k.slice(pre.length) > String(p.after));
        return { entries: names.slice(0, PHONE_FILES_LIST_MAX).map((k) => this.#entry(k)), more: names.length > PHONE_FILES_LIST_MAX };
      }
      case "files.read": {
        const f = this.files.get(this.#inside(p.path));
        if (f === undefined) throw new Refused("not_found", `${String(p.path)} doesn't exist`);
        return { data: Buffer.from(f.bytes.slice(Number(p.offset), Number(p.offset) + Number(p.length))).toString("base64"), size: f.bytes.length };
      }
      case "files.upload": {
        const have = this.uploads.get(String(p.upload)) ?? new Uint8Array(0);
        const next = p.offset === have.length ? new Uint8Array(Buffer.concat([have, Buffer.from(String(p.data), "base64")])) : have;
        this.uploads.set(String(p.upload), next);
        return { have: next.length };
      }
      case "files.commit": {
        const path = this.#inside(p.path), up = this.uploads.get(String(p.upload));
        if (up === undefined || up.length !== p.size) throw new Refused("invalid", "that upload isn't whole");
        if (this.#entry(path) !== null && p.replace !== true) throw new Refused("conflict", `${path} already exists`);
        this.uploads.delete(String(p.upload));
        this.put(path, up);
        return { entry: this.#entry(path) };
      }
      case "files.mkdir": { const path = this.#inside(p.path); this.#folders(`${path}/x`); return { entry: this.#entry(path) }; }
      case "files.move": {
        const from = this.#inside(p.from), to = this.#inside(p.to);
        if (this.#entry(from) === null) throw new Refused("not_found", `${from} doesn't exist`);
        if (this.#entry(to) !== null) throw new Refused("conflict", `${to} already exists`);
        const moved = (k: string) => (k === from ? to : k.startsWith(`${from}/`) ? `${to}${k.slice(from.length)}` : undefined);
        this.#folders(to);
        for (const [k, f] of [...this.files]) { const n = moved(k); if (n !== undefined) { this.files.delete(k); this.files.set(n, f); } }
        for (const k of [...this.dirs]) { const n = moved(k); if (n !== undefined) { this.dirs.delete(k); this.dirs.add(n); } }
        return { entry: this.#entry(to) };
      }
      case "files.remove": {
        const path = this.#inside(p.path);
        if (this.#entry(path) === null) return { removed: false };
        for (const k of [...this.files.keys()]) if (k === path || k.startsWith(`${path}/`)) this.files.delete(k);
        for (const k of [...this.dirs]) if (k === path || k.startsWith(`${path}/`)) this.dirs.delete(k);
        return { removed: true };
      }
      default: throw new Refused("invalid", `${method} isn't served`);
    }
  }
}
