// A program of late-stage.test.ts's: stages a small bundled tree while one file call is held back, as a disk that something else is
// reading holds one. The call is replaced on the module before the staging's own modules load (sync-clock.ts says why that holds),
// so what runs is the staging as it is. Prints one JSON object: what came of it.
//
//   bun held-stage.ts <home> <what is held, or "nothing"> <how long in ms, or "never"> [again after ms]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";

const [home, held, howLong, again] = process.argv.slice(2) as [string, string, string, string | undefined];
const files = createRequire(import.meta.url)("node:fs/promises") as Record<string, (...a: unknown[]) => Promise<unknown>>;
let release: () => void = () => {};
const back = howLong === "never" ? new Promise<void>((r) => { release = r; }) : undefined;
let holds = 0;
/** Holds the first call of `name` on a path that ends in `end`, then makes it as it was asked. */
const hold = (name: string, end: string): void => {
  const real = files[name]!;
  files[name] = async (...a) => {
    if (String(a[0]).split(sep).join("/").endsWith(end) && holds++ === 0) await (back ?? Bun.sleep(Number(howLong)));
    return real(...a);
  };
};
if (held === "write") hold("writeFile", "/good/data/f1.txt");
else if (held === "read") hold("open", "/plugins/good/data/f1.txt");
else if (held === "recheck") hold("open", "/bundled-plugins/good/data/f1.txt");
/** The most bytes one write call was given. */
let largest = 0;
const saw = (data: unknown, length?: unknown): void => { largest = Math.max(largest, typeof length === "number" ? length : (data as Uint8Array).byteLength); };
const [write, open] = [files.writeFile!, files.open!];
files.writeFile = (...a) => { saw(a[1]); return write(...a); };
files.open = async (...a) => {
  const h = await open(...a) as { write(...b: unknown[]): Promise<unknown> };
  const real = h.write.bind(h);
  h.write = (...b) => { saw(b[0], b[2]); return real(...b); };
  return h;
};

const { stageBundledPlugins, stageBundledPluginsAsync, stagedBundledDir, BundledStageStopped } = await import("../bundled-stage");
const { measureBundledTree } = await import("../../bundled-plugins-dir");
const root = join(home, "plugins");
const manifest = measureBundledTree(root);
// "changed": a byte of one plugin isn't the build's.
if (process.env.CHANGED === "1") (await import("node:fs")).writeFileSync(join(root, "other", "data", "f0.txt"), "other X");
const out = stagedBundledDir(home);
if (held === "recheck") stageBundledPlugins({ root, manifest, out });
const lines: string[] = [];
const from = performance.now();
let stopping = false;
if (process.env.STOP_AT !== undefined) setTimeout(() => { stopping = true; }, Number(process.env.STOP_AT));
const ended = await Promise.race([
  stageBundledPluginsAsync({ root, manifest, out, stopping: () => stopping, log: (l: string) => lines.push(l), lateMs: 200, ...(again === undefined ? {} : { againMs: Number(again) }) } as Parameters<typeof stageBundledPluginsAsync>[0])
    .then((r) => ({ staged: r.staged, refused: r.refused, digests: r.digests.size }), (e: Error) => ({ error: e instanceof BundledStageStopped ? "stopped" : e.message })),
  Bun.sleep(8_000).then(() => "never ended" as const),
]);
const ms = Math.round(performance.now() - from);
const linesThen = [...lines];
const tree = (dir: string): Record<string, string> => {
  const all: Record<string, string> = {};
  if (existsSync(dir)) for (const f of readdirSync(dir, { recursive: true }) as string[]) if (statSync(join(dir, f)).isFile()) all[f.split(sep).join("/")] = Bun.hash(readFileSync(join(dir, f))).toString(16);
  return all;
};
const copy = tree(out);
// The held call comes back after all: nothing of the staged copy changes for it, and what it was making goes.
release();
await Bun.sleep(500);
console.log(JSON.stringify({ ended, ms, holds, largest, lines: linesThen, copy, source: tree(root), copyLater: tree(out), run: existsSync(join(home, "run")) ? readdirSync(join(home, "run")).sort() : [] }));
process.exit(0);
