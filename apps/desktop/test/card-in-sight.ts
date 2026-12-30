// The run of test/card-in-sight/ for its row in sealed-layout.test.ts: both apps' own card layers and one Electron, its lines read back.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Case, Place } from "./card-in-sight/page";

export type Seen = Case & Place & { size: [number, number]; error?: string };
const root = join(import.meta.dir, "..", "..", "..");
const css = (...files: string[]) => files.map((f) => readFileSync(join(root, f), "utf8")).join("\n");
/** What the two sheets take from the theme for a card's place. */
const ROOM = ":root{--moss-space-xs:4px;--moss-space-s:8px;--moss-space-m:12px;--moss-space-l:16px;--moss-space-xl:24px;--moss-line-width:1px;--moss-plugin-moss-bar-height:44px;--bar-h:44px}";

const long = { id: "long", whole: true, high: [479, 1400] }, older = { id: "older", whole: true, high: [607] };
const CARDS: Case["cards"][] = [
  [long],
  [older, { id: "newer", whole: true, high: [479] }],
  // Low as it comes, and its words come after its place was chosen; the older one's change too.
  [{ ...older, high: [200, 900] }, { id: "newer", whole: true, high: [120, 700] }],
  [older, { id: "newer", high: [300] }],
  [older, { id: "between", high: [500] }, { id: "newest", whole: true, high: [479, 640] }],
];
export const SIZES: [number, number][] = [[1280, 820], [900, 600], [640, 480]];
export const CASES: Case[] = (["code", "moss"] as const).flatMap((app) => (["settings", "window"] as const).flatMap((layer) => CARDS.map((cards) => ({ app, layer, cards }))));

export async function sightRun(electron: string): Promise<{ status: number | null; signal: string | null; seen: Seen[]; printed: string }> {
  const dir = mkdtempSync(join(tmpdir(), "moss-card-in-sight-"));
  try {
    const at = join(import.meta.dir, "card-in-sight");
    const main = await Bun.build({ entrypoints: [join(at, "main.ts")], outdir: dir, target: "node", format: "cjs", external: ["electron"], naming: "main.cjs", ...{ macros: false } });
    const page = await Bun.build({ entrypoints: [join(at, "page.tsx")], outdir: dir, target: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"' }, naming: "page.js", ...{ macros: false } });
    for (const built of [main, page]) if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    const settings = "plugins/moss/plugins/settings/client/styles.css";
    writeFileSync(join(dir, "in.json"), JSON.stringify({
      cases: CASES, sizes: SIZES, code: ROOM + css("plugins/moss/plugins/shell/client/styles.css", settings),
      moss: ROOM + css("apps/moss/src/window/window.css", "apps/moss/src/window/pages.css", settings),
    }));
    const out = join(dir, "seen.txt");
    const env: NodeJS.ProcessEnv = { ...process.env, MOSS_SIGHT_IN: join(dir, "in.json"), MOSS_SIGHT_OUT: out, MOSS_SIGHT_PAGE: join(dir, "page.js") };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, join(dir, "main.cjs")], { env, encoding: "utf8", timeout: 240_000, killSignal: "SIGKILL" });
    const seen = existsSync(out) ? readFileSync(out, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Seen) : [];
    return { status: r.status, signal: r.signal, seen, printed: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-2500) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
