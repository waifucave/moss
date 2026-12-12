// The probe plugin's host half: the one thing a plugin page cannot do for itself, `downloads.read` (a host half's own
// read of a file of its ready download, index.html included). `ui.index` answers what index.html names; `ui.probe`
// answers which of some small files the plugin can read, and their sizes.
import { parseIndex } from "../shared/names";

interface HostApi {
  downloads: { read(name: string, path: string, opts?: { encoding?: "utf8" }): Promise<string | Uint8Array> };
}

let api: HostApi | undefined;

export function start(a: HostApi): void {
  api = a;
}

export function stop(): void {
  api = undefined;
}

const need = (): HostApi => api ?? (() => { throw new Error("the probe's host half isn't started"); })();
const text = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200);
const nameOf = (args: unknown): string => {
  const n = (args as { name?: unknown } | null)?.name;
  if (typeof n !== "string" || n === "") throw new Error("a download's name is needed");
  return n;
};

export const ui = {
  async hello(): Promise<{ ok: true }> {
    need();
    return { ok: true };
  },
  /** `downloads.read(name, "index.html", { encoding: "utf8" })`, parsed. */
  async index(args: unknown): Promise<{ ms: number; length: number; tags: string[]; files: string[]; canvases?: string[]; glue?: string; wasm?: string }> {
    const t0 = Date.now();
    const html = (await need().downloads.read(nameOf(args), "index.html", { encoding: "utf8" })) as string;
    return { ms: Date.now() - t0, length: html.length, ...parseIndex(html) };
  },
  /** `downloads.read(name, path)` of each path (at most 24): its size, or why it was refused. */
  async probe(args: unknown): Promise<{ files: { path: string; size?: number; error?: string }[] }> {
    const name = nameOf(args);
    const paths = ((args as { paths?: unknown } | null)?.paths ?? []) as unknown[];
    const files: { path: string; size?: number; error?: string }[] = [];
    for (const p of paths.filter((x): x is string => typeof x === "string").slice(0, 24)) {
      try {
        const b = (await need().downloads.read(name, p)) as Uint8Array;
        files.push({ path: p, size: b.length });
      } catch (e) {
        files.push({ path: p, error: text(e) });
      }
    }
    return { files };
  },
};
