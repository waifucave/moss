// The host half's own types: the parts of the plugin API it uses, and how it reads a snapshot piece. The panel's other
// answers are the contract's (shared/contract.ts), checked at run time where the panel's data comes in.

/** What the host half uses of the plugin API (the real `HostPluginApi` has all of it; a test hands a fake). */
export interface SceneApi {
  storage: { readonly dataFolder?: string; synced: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete?(key: string): Promise<void>; keys?(): Promise<string[]>; watch?(listener: (key: string) => void): () => void } };
  /** Which environment this is. */
  plugin?: { readonly computer: string; readonly device?: string };
  ui: { send(event: string, data?: unknown): void | Promise<void> };
}

/** Whose tool call it is, as the core recorded it (`api.tools.currentCaller`). */
export interface ToolCaller { sessionId: string; sessionKind: string; bot?: string }

/** panel -> host, `host.call("snapshotDone", …)`, as this half reads it: the contract's `SnapshotDone` (pieces `seq` from 0 with
 *  `last`, or `error`), and also tolerated, a whole picture in one answer with no `seq`. */
export type SnapshotPiece = { id: string } & Partial<{ seq: number; last: boolean; png: string; error: string }>;

export type { ModelInfo } from "../shared/contract";
