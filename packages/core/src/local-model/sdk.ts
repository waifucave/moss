// The agent SDK's local engine, asked for by name: a runtime without it (before the first release that carries the provider `local`)
// has no local model, and MOSS says so where it is asked; nothing else changes. Once the pin is at such a release, these
// types are the SDK's own and this file goes.
import * as runtime from "@waifucave/clover-provider-runtime";
import { loadCatalog, type WinterCatalog } from "@waifucave/clover-provider-catalog";
import type { LocalModelFacts } from "./model";

/** The catalog provider of the model the runtime runs itself. */
export const LOCAL_PROVIDER_ID = "local";

/** `ToolWords` of the agent SDK: a built-in tool in the host's own few words. */
export interface ToolWords { description: string; properties?: Record<string, string> }

export interface EngineRefusal { reason: string; lasting: boolean }

export interface LocalEngine {
  readonly model: LocalModelFacts;
  state(): string;
  /** Why it can't start here and now; `lasting`: it never will on this computer. */
  refusal(): EngineRefusal | undefined;
  stop(): Promise<void>;
  /** What was kept of one chat, or of every one, goes. */
  forget(chat: string): void;
  forgetAll(): void;
}
export interface LocalEngineDoor { readonly baseUrl: string; addressOf(chat: string): string; close(): Promise<void> }
export interface LocalEngineOptions {
  files: unknown;
  stateDir?: string;
  /** Keeps what the model has read of each chat in this folder, for when the engine has been let go. */
  reading?: { dir: string };
  idleMs?: number;
  memory?: () => { totalBytes: number; freeBytes: number };
  launch?: unknown;
  log?(line: string): void;
}

interface EngineSdk {
  createLocalEngine(o: LocalEngineOptions): LocalEngine;
  openLocalEngineDoor(engine: LocalEngine, o?: { picture?(name: string): Promise<{ mediaType: string; data: string } | undefined> }): Promise<LocalEngineDoor>;
  localPictureMark(name: string): string;
  readLocalEngineFiles(dir: string): unknown | undefined;
  /** The model as a session's catalog: its provider and its one row. */
  localModelCatalog(model: LocalModelFacts): WinterCatalog;
}

/** The SDK's local engine, when this runtime has one. */
export function localEngineSdk(): EngineSdk | undefined {
  const sdk = runtime as unknown as Partial<EngineSdk>;
  if (typeof sdk.createLocalEngine !== "function" || typeof sdk.openLocalEngineDoor !== "function" || typeof sdk.readLocalEngineFiles !== "function" || typeof sdk.localModelCatalog !== "function") return undefined;
  if (!loadCatalog().providers.some((p) => p.id === LOCAL_PROVIDER_ID)) return undefined;
  return sdk as EngineSdk;
}

/** The SDK's stager, for the builds (scripts/local-model.ts): it downloads the pinned files, checks each and lays them out. */
export interface EngineStager {
  stageLocalEngine(o: { dir: string; target: string; model: LocalModelFacts; cache?: string; log?(line: string): void }): Promise<{ engineFiles: string[] }>;
  readLocalEngineFiles(dir: string): { model: { id: string; displayName: string } } | undefined;
}
export function localEngineStager(): EngineStager | undefined {
  const sdk = runtime as unknown as Partial<EngineStager>;
  return localEngineSdk() !== undefined && typeof sdk.stageLocalEngine === "function" ? (sdk as EngineStager) : undefined;
}
