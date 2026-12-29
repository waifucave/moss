// The run of test/sealed-redraw/main.ts for its row in sealed-layout.test.ts: built with the product's own module, one Electron, its lines read back.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface RedrawRound { round: number; kind: string; did: string; back: string; said: string[]; went: boolean }

export async function redrawRun(electron: string, rounds: number): Promise<{ status: number | null; signal: string | null; rounds: RedrawRound[]; printed: string }> {
  const dir = mkdtempSync(join(tmpdir(), "moss-sealed-redraw-"));
  try {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "sealed-redraw", "main.ts")], outdir: dir, target: "node", format: "cjs", external: ["electron"], naming: "main.cjs", ...{ macros: false } });
    if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    const out = join(dir, "rounds.txt");
    const env: NodeJS.ProcessEnv = { ...process.env, MOSS_REDRAW_OUT: out, MOSS_REDRAW_ROUNDS: String(rounds) };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, join(dir, "main.cjs")], { env, encoding: "utf8", timeout: 180_000, killSignal: "SIGKILL" });
    const lines = existsSync(out) ? readFileSync(out, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as RedrawRound) : [];
    return { status: r.status, signal: r.signal, rounds: lines, printed: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-1500) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
