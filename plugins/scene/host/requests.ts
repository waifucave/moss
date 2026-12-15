// Requests to the open panel and its answers. Only an open panel can draw the view or write a file, so the host sends a
// request with `ui.send` and waits: the first answer wins, none in time means no panel took it (the caller is told so
// plainly, never left hanging). A snapshot's answer comes in pieces (a call carries at most 64 KiB), put back together
// here and held to PICTURE_MAX_BYTES.
import { EVENT_SNAPSHOT, MAX_SNAPSHOT_BYTES } from "../shared/contract";
import type { SceneApi, SnapshotPiece } from "./types";

/** How long a snapshot may take, from the request to its last piece; an export, which writes a file, may take longer. */
export const SNAPSHOT_MS = 10_000;
export const EXPORT_MS = 30_000;
/** The most a picture may weigh once decoded. */
export const PICTURE_MAX_BYTES = MAX_SNAPSHOT_BYTES;

type Handler = (message: Record<string, unknown> | undefined) => void;

export class Requests {
  readonly #pending = new Map<string, Handler>();
  readonly #extenders = new Map<string, () => void>();
  #n = 0;

  newId(): string {
    return `s${++this.#n}-${Date.now().toString(36)}`;
  }

  /** A panel's answer (or a piece of one) to the request it names; false when nothing waits for it. */
  deliver(args: unknown): boolean {
    const id = (args as { id?: unknown } | null | undefined)?.id;
    if (typeof id !== "string") return false;
    const h = this.#pending.get(id);
    if (h === undefined) return false;
    h(args as Record<string, unknown>);
    return true;
  }

  /** A request still waiting gets its whole time again (a file arriving in pieces is alive). */
  extend(id: string): void {
    this.#extenders.get(id)?.();
  }

  /** Every request still waiting ends with no answer (the host half is stopping). */
  clear(): void {
    const all = [...this.#pending.values()];
    this.#pending.clear();
    for (const h of all) h(undefined);
  }

  /** Sends `event` with a new id and resolves with what `onMessage` settles, or undefined when it doesn't in `ms`.
   *  `onMessage` returns a value to settle with, or `undefined` to keep waiting. */
  async request<T>(a: Pick<SceneApi, "ui">, event: string, body: Record<string, unknown>, ms: number, onMessage: (m: Record<string, unknown>) => T | undefined, onId?: (id: string) => void): Promise<T | undefined> {
    const id = this.newId();
    onId?.(id);
    const answered = new Promise<T | undefined>((resolve) => {
      const finish = (v: T | undefined) => { clearTimeout(timer); this.#pending.delete(id); this.#extenders.delete(id); resolve(v); };
      let timer = setTimeout(() => finish(undefined), ms);
      this.#extenders.set(id, () => { clearTimeout(timer); timer = setTimeout(() => finish(undefined), ms); });
      this.#pending.set(id, (m) => {
        if (m === undefined) return finish(undefined);
        const r = onMessage(m);
        if (r !== undefined) finish(r);
      });
    });
    try {
      await a.ui.send(event, { id, ...body });
    } catch (e) {
      this.#pending.get(id)?.(undefined); // ends it at once: its timer and extender go with it
      throw e;
    }
    return answered;
  }
}

/** Hands one request to the open panels and waits for the first answer; undefined when none comes in `ms`. */
export function askFirst(r: Requests, a: Pick<SceneApi, "ui">, event: string, body: Record<string, unknown>, ms: number, onId?: (id: string) => void): Promise<unknown> {
  return r.request<unknown>(a, event, body, ms, (m) => m, onId);
}

export type Picture = { png: string } | { error: string };

/** Asks for a snapshot and puts its pieces together: the base64 of a PNG, an `error` the panel gave, or ours (a lost
 *  piece, a picture over `max` bytes, bytes that aren't a PNG); undefined when no panel answered in `ms`. */
export async function takeSnapshot(r: Requests, a: Pick<SceneApi, "ui">, body: Record<string, unknown>, ms = SNAPSHOT_MS, max = PICTURE_MAX_BYTES): Promise<Picture | undefined> {
  const parts: string[] = [];
  let expected = 0;
  let chars = 0;
  const cap = Math.ceil((max * 4) / 3) + 8;
  const limit = max >= 1024 * 1024 ? `${Math.round(max / (1024 * 1024))} MB` : `${max} bytes`;
  return r.request<Picture>(a, EVENT_SNAPSHOT, body, ms, (m) => {
    const p = m as unknown as SnapshotPiece;
    r.extend(p.id); // a picture arriving in pieces is alive: its time starts again with each
    if (typeof p.error === "string") return { error: p.error.slice(0, 300) };
    if (typeof p.png !== "string") return { error: "the panel answered without a picture" };
    if (p.seq === undefined) {
      parts.push(p.png);
    } else {
      if (!Number.isInteger(p.seq) || p.seq < 0) return { error: "the panel sent a piece of the picture with no place" };
      if (p.seq < expected) return undefined; // a piece heard twice
      if (p.seq > expected) return { error: "a piece of the picture was lost on the way" };
      parts.push(p.png);
      expected++;
    }
    chars += p.png.length;
    if (chars > cap) return { error: `the picture is bigger than ${limit}` };
    if (p.seq !== undefined && p.last !== true) return undefined;
    const bytes = Buffer.from(parts.join(""), "base64");
    if (bytes.length > max) return { error: `the picture is bigger than ${limit}` };
    if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return { error: "the panel's picture was not a PNG" };
    return { png: bytes.toString("base64") };
  });
}
