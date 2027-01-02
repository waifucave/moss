// The built-in browser on Windows: every connection it asks for is made, and Windows gives the ports in turn (`packages/app-release/src/chromium-features.ts`).
// CI ONLY. Counted on Windows Server 2025 on 2027-01-02, 120,000 connections each: 6 not made (10055, "no buffer space") as Chromium is, none as MOSS starts it.
// So few would seldom show in the 5,000 here; that the ports come in turn shows at once, and says that the switch still has its name and does its work.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { disabledFeatures } from "@waifucave/moss-app-release/chromium-features";

const root = join(import.meta.dir, "..");

test.if(process.platform === "win32" && process.env.CI === "true" && process.env.MOSS_UI_TESTS === "1")("every connection the browser asks Windows for is made, each with the next port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-browser-ports-")), out = join(dir, "result.json");
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, "browser", "ports-main.ts")], outdir: dir, target: "node", format: "esm", external: ["electron"], naming: "ports-main.mjs", ...{ macros: false } });
  if (!built.success) throw new Error(built.logs.map(String).join("\n"));
  const electron = createRequire(join(root, "package.json"))("electron") as string;
  const env: NodeJS.ProcessEnv = { ...process.env, MOSS_PORTS_OUT: out, MOSS_PORTS_N: "5000" };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron, [`--user-data-dir=${join(dir, "user-data")}`, "--no-proxy-server", `--disable-features=${disabledFeatures("")}`, join(dir, "ports-main.mjs")], { env, encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL" });
  expect(r.status, `${r.stdout}${r.stderr}`.slice(-3000)).toBe(0);
  const seen = JSON.parse(readFileSync(out, "utf8")) as { wanted: number; reached: number; said: Record<string, number>; inTurn: number };
  console.log(`the browser's connections: ${JSON.stringify(seen)}`);
  expect([seen.reached, seen.said]).toEqual([seen.wanted, { ERR_CONNECTION_RESET: seen.wanted }]);
  // (Nearly 100 in turn, where it is drawn 0: another program's connections take a port in between.)
  expect(seen.inTurn).toBeGreaterThan(80);
}, 180_000);
