// The run of test/card-settling/ for its row in sealed-layout.test.ts: the island's own card and one Electron, its lines read back.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Settled { kind: "steps" | "plays"; came: boolean; went: boolean; ends: boolean }

export async function settlingRun(electron: string, plays: number): Promise<{ status: number | null; signal: string | null; cards: Settled[]; printed: string }> {
  const dir = mkdtempSync(join(tmpdir(), "moss-card-settling-"));
  try {
    const at = join(import.meta.dir, "card-settling");
    const main = await Bun.build({ entrypoints: [join(at, "main.ts")], outdir: dir, target: "node", format: "cjs", external: ["electron"], naming: "main.cjs", ...{ macros: false } });
    const page = await Bun.build({ entrypoints: [join(at, "page.tsx")], outdir: dir, target: "browser", format: "iife", define: { "process.env.NODE_ENV": '"production"' }, naming: "page.js", ...{ macros: false } });
    for (const built of [main, page]) if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    const out = join(dir, "cards.txt");
    const env: NodeJS.ProcessEnv = { ...process.env, MOSS_SETTLING_OUT: out, MOSS_SETTLING_PAGE: join(dir, "page.js"), MOSS_SETTLING_PLAYS: String(plays) };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, join(dir, "main.cjs")], { env, encoding: "utf8", timeout: 180_000, killSignal: "SIGKILL" });
    const cards = existsSync(out) ? readFileSync(out, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Settled) : [];
    return { status: r.status, signal: r.signal, cards, printed: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-1500) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
