// Stand-ins for the plugin API the host half uses, shared by the host-*.test.ts files. The store refuses keys the core's
// store refuses and holds up to `limit` bytes for everything together, as the real one does.
import { Scenes } from "../host/scenes";
import type { SceneApi } from "../host/types";

export const STORE_KEY = /^(?!\.)(?!moss\.)(?!.*\.\.)[A-Za-z0-9._-]{1,128}$/;
export interface Sent { event: string; data: any }
export interface FakeOptions { /** The plugin's data folder; none: a MOSS without one. */ dataFolder?: string; /** The environment's name. */ computer?: string; limit?: number; files?: Record<string, string>; caller?: { sessionId: string; sessionKind: string; bot?: string } | undefined }

export function fakeApi(o: FakeOptions = {}) {
  const store = new Map<string, unknown>();
  const sent: Sent[] = [];
  const written: { path: string; text: string }[] = [];
  const size = () => new TextEncoder().encode(JSON.stringify(Object.fromEntries(store))).length;
  const watchers = new Set<(key: string) => void>();
  const state = { caller: o.caller, limit: o.limit ?? Infinity };
  const tell = (k: string) => { for (const w of [...watchers]) w(k); };
  const api = {
    plugin: { computer: o.computer ?? "Studio" },
    storage: {
      ...(o.dataFolder === undefined ? {} : { dataFolder: o.dataFolder }),
      synced: {
        get: async (k: string) => store.get(k),
        set: async (k: string, v: unknown) => {
          if (!STORE_KEY.test(k)) throw new Error(`${JSON.stringify(k)} isn't a store key`);
          const before = store.has(k) ? store.get(k) : undefined;
          const had = store.has(k);
          store.set(k, JSON.parse(JSON.stringify(v)));
          const n = size();
          if (n > state.limit) {
            if (had) store.set(k, before); else store.delete(k);
            throw new Error(`the synced store holds up to ${state.limit} bytes; this would make it ${n}`);
          }
          tell(k);
        },
        delete: async (k: string) => { if (store.delete(k)) tell(k); },
        keys: async () => [...store.keys()].sort(),
        watch: (l: (key: string) => void) => { watchers.add(l); return () => void watchers.delete(l); },
      },
    },
    ui: { send: (event: string, data?: unknown) => { sent.push({ event, data }); } },
    files: {
      stat: async (p: string) => (o.files !== undefined && p in o.files ? { type: o.files[p]! } : null),
      write: async (path: string, data: Uint8Array) => { written.push({ path, text: Buffer.from(data).toString() }); },
    },
    tools: { currentCaller: async () => { if (state.caller === undefined) throw new Error("not serving a tool call"); return { ...state.caller }; } },
  };
  /** Another environment's store takes this one's place, whole, as the core's sync does (`replaceFromSync`). */
  const arrive = (from: ReadonlyMap<string, unknown>) => {
    const was = new Map(store), next = new Map([...from].map(([k, v]) => [k, structuredClone(v)] as const));
    store.clear();
    for (const [k, v] of next) store.set(k, v);
    for (const k of new Set([...was.keys(), ...next.keys()])) if (JSON.stringify(was.get(k)) !== JSON.stringify(next.get(k))) tell(k);
  };
  return { api: api as unknown as SceneApi & Record<string, unknown>, store, sent, written, size, state, watchers, arrive };
}

export function fakeScenes(o: FakeOptions & { now?: () => number } = {}) {
  const f = fakeApi(o);
  const scenes = new Scenes(f.api, o.now);
  return { ...f, scenes };
}

/** The bytes of a tiny PNG (its signature and filler), as base64. */
export function pngBase64(length = 100): string {
  const b = Buffer.alloc(length, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b.toString("base64");
}

/** A picture cut into base64 pieces of `size` characters (a multiple of 4) as the panel's answers. */
export function pieces(id: string, base64: string, size = 8): { id: string; seq: number; last: boolean; png: string }[] {
  const out: { id: string; seq: number; last: boolean; png: string }[] = [];
  for (let at = 0, seq = 0; at < base64.length; at += size, seq++) out.push({ id, seq, last: at + size >= base64.length, png: base64.slice(at, at + size) });
  return out;
}
