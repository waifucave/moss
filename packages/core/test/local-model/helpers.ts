import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as runtime from "@waifucave/clover-provider-runtime";
import { LocalModelService } from "../../src/local-model/service";
import { MOSS_LOCAL_MODEL } from "../../src/local-model/model";
import { localEngineSdk } from "../../src/local-model/sdk";

const GIB = 1024 ** 3;

/** Whether the linked agent runtime has the local engine (`local-model/sdk.ts`): the rows that run it need one that does. */
export const HAS_LOCAL_ENGINE = localEngineSdk() !== undefined;

const cleanups: (() => unknown)[] = [];
export const cleanUpWith = (fn: () => unknown): void => { cleanups.push(fn); };
export async function cleanUp(): Promise<void> { for (const c of cleanups.splice(0).reverse()) await c(); }
export function temp(): string {
  const d = mkdtempSync(join(tmpdir(), "moss-local-"));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

/** A staged folder as a build has it, with empty files in place of the engine and the weights. */
export function stagedFolder(): string {
  const dir = temp();
  const sdk = runtime as unknown as { writeLocalEngineManifest(dir: string, model: unknown): void };
  mkdirSync(join(dir, "engine"));
  mkdirSync(join(dir, "model"));
  writeFileSync(join(dir, "engine", process.platform === "win32" ? "llama-server.exe" : "llama-server"), "");
  for (const f of [MOSS_LOCAL_MODEL.weights, MOSS_LOCAL_MODEL.vision]) writeFileSync(join(dir, "model", f.name), "");
  sdk.writeLocalEngineManifest(dir, MOSS_LOCAL_MODEL);
  return dir;
}

export interface FakeLocal {
  service: LocalModelService;
  /** The requests the engine got, parsed. */
  asked(): { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; description: string } }[] }[];
  starts(): number;
  stops(): number;
  /** How many engines have ended, however they were ended (Windows gives a program no word before). */
  ended(): number;
  /** Starts and what was kept and brought back, in order. */
  orders(): string[];
}

export function fakeLocalModel(o: { home?: string; enabled?: () => boolean; totalGb?: number; idleMs?: number; promptTokens?: number } = {}): FakeLocal {
  const log = join(temp(), "log");
  const lines = (): string[] => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const service = new LocalModelService({
    dir: stagedFolder(), home: o.home ?? temp(), enabled: o.enabled ?? (() => true),
    engine: {
      ...(o.idleMs === undefined ? {} : { idleMs: o.idleMs }),
      memory: () => ({ totalBytes: (o.totalGb ?? 16) * GIB, freeBytes: 8 * GIB }),
      launch: (args: string[], env: Record<string, string>) => spawn(process.execPath, [join(import.meta.dir, "fake-llama-server.mjs"), ...args],
        { env: { ...env, FAKE_LOG: log, FAKE_TOKENS: String(o.promptTokens ?? 900) }, stdio: ["ignore", "ignore", "pipe"] }),
    },
  });
  cleanups.push(() => service.close());
  return {
    service,
    asked: () => lines().filter((l) => l.startsWith("ask ")).map((l) => JSON.parse(l.slice(4))),
    starts: () => lines().filter((l) => l.startsWith("start ")).length,
    ended: () => lines().filter((l) => l.startsWith("start ")).filter((l) => { try { process.kill(Number(l.split(" ")[1]), 0); return false; } catch { return true; } }).length,
    orders: () => lines().filter((l) => /^(start|save|restore)/.test(l)).map((l) => l.replace(/^start .*/, "start")),
    stops: () => lines().filter((l) => l === "stop").length,
  };
}
