// The host half's own types: the parts of the plugin API it uses, and the two panel answers the contract
// (shared/contract.ts) gets from lane 3D-1 (a chunked snapshot piece, and the loaded model's report). They are checked at
// run time where the panel's data comes in; when the contract carries the same types they can be imported from there.
import type { Scope } from "../shared/contract";

/** What the host half uses of the plugin API (the real `HostPluginApi` has all of it; a test hands a fake). */
export interface SceneApi {
  storage: { synced: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; delete?(key: string): Promise<void>; keys?(): Promise<string[]> } };
  ui: { send(event: string, data?: unknown): void | Promise<void> };
}

/** Whose tool call it is, as the core recorded it (`api.tools.currentCaller`). */
export interface ToolCaller { sessionId: string; sessionKind: string; bot?: string }

/** panel -> host, `host.call("snapshotDone", …)`: one piece of the PNG (base64, at most 48 KiB, `seq` from 0, `last` on the
 *  final piece), or the whole picture in one (no `seq`), or `error`. */
export interface SnapshotPiece { id: string; seq?: number; last?: boolean; png?: string; error?: string }

/** panel -> host, `host.call("modelInfo", …)`: what a model file the panel loaded holds. */
export interface ModelInfo {
  scope: Scope;
  path: string;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  nodeNames: string[];
  boneNames: string[];
  triangles: number;
  error?: string;
}
