// The run of test/card-closing/main.ts for the row in sealed-layout.test.ts: built with the product's own modules, one Electron, its lines read back.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Round { round: number; after: number; early: boolean; shown?: boolean; showing?: string; known?: string; ended?: boolean }
export interface Closing { status: number | null; signal: string | null; rounds: Round[]; last: string; kept?: { visible: boolean; height: number }; printed: string }

export async function closingRun(electron: string, rounds: number): Promise<Closing> {
  const dir = mkdtempSync(join(tmpdir(), "moss-card-closing-"));
  try {
    const built = await Bun.build({ entrypoints: [join(import.meta.dir, "card-closing", "main.ts")], outdir: dir, target: "node", format: "cjs", external: ["electron"], naming: "main.cjs" });
    if (!built.success) throw new Error(built.logs.map(String).join("\n"));
    const out = join(dir, "rounds.txt");
    const env: NodeJS.ProcessEnv = { ...process.env, MOSS_CLOSING_OUT: out, MOSS_CLOSING_ROUNDS: String(rounds) };
    delete env.ELECTRON_RUN_AS_NODE;
    const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, join(dir, "main.cjs")], { env, encoding: "utf8", timeout: 240_000, killSignal: "SIGKILL" });
    const lines = existsSync(out) ? readFileSync(out, "utf8").trim().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Round & { kept?: boolean; visible?: boolean; height?: number }) : [];
    const kept = lines.find((l) => l.kept === true);
    return {
      status: r.status, signal: r.signal, rounds: lines.filter((l) => l.ended !== undefined), last: JSON.stringify(lines.at(-1) ?? null),
      ...(kept !== undefined ? { kept: { visible: kept.visible === true, height: kept.height ?? 0 } } : {}),
      printed: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-1500),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
