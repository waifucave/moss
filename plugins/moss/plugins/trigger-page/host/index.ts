// The page trigger's host half (moss/trigger-page, spec §7). A routine whose trigger is `{ type: page, url, part?, every?, browser? }` runs when that page, or that part of
// it, changed. The engine arms it here; the looking (src/watch.ts) needs no model, uses the core’s fetch or a hidden browser tab, and keeps what it read last
// in the plugin's own folder.
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   page                  the handler of the `triggers` entry: `check` (one look, while the bot makes it), `arm`, `disarm`
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import type { BrowserWatch } from "../src/fields";
import { PageWatch, type Kept } from "../src/watch";

type Api = Pick<HostPluginApi, "net" | "routines" | "storage">;
let watch: PageWatch | undefined;

/** The last text of each page, in one file. */
function keptIn(folder: string | undefined): { read(): Record<string, Kept>; write(all: Record<string, Kept>): void } {
  if (folder === undefined) return { read: () => ({}), write: () => {} };
  const file = join(folder, "pages.json");
  return {
    read() { try { const v = JSON.parse(readFileSync(file, "utf8")) as { v?: unknown; pages?: Record<string, Kept> }; return v.v === 1 && v.pages !== null && typeof v.pages === "object" ? v.pages : {}; } catch { return {}; } },
    write(pages) { mkdirSync(folder, { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify({ v: 1, pages }), { mode: 0o600 }); renameSync(`${file}.new`, file); },
  };
}

export function start(api: Api): void {
  watch = new PageWatch({
    fetch: (url, init) => api.net.fetch(url, init),
    page: (url, id) => id ? api.net.page(url, id) : api.net.page(url),
    now: () => Date.now(),
    after: (ms, fn) => { const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(t); },
    fire: (routine, text) => api.routines.fire(routine, "page", text),
    kept: keptIn(api.storage.dataFolder),
    log: (line) => console.log(line),
  });
}
export function stop(): void { watch?.close(); watch = undefined; }

const on = (): PageWatch => { if (watch === undefined) throw new Error("the page trigger isn't started yet"); return watch; };
export const page = {
  check: (args: { fields: Record<string, unknown>; watch?: BrowserWatch }) => on().check(args.fields, args.watch),
  arm: (args: { routine: string; fields: Record<string, unknown>; watch?: BrowserWatch }) => on().arm(args.routine, args.fields, args.watch),
  disarm: (args: { routine: string }) => on().disarm(args.routine),
};
