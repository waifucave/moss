// WHERE THE STREAM COMES FROM: the one file that knows how a program's bytes reach the host half. Nothing else in the plugin does.
// It uses the engine's `api.outside.spawn` (lead L8's call: `spawn(program, args?, { name?, env?, restart? })` answers
// `{ name, stdout, stdin }`: no port, no token) and `api.outside.stop(name)`. The SDK's types don't have `spawn` yet, so the shape is
// written here and the call is checked for: a MOSS without it says so in plain words, which the panel shows as text.
//
// WHEN L8's CALL LANDS: (1) add `SPAWNS_ENTRY` to `moss.json` as `host.outside.spawns` (today's schema is strict and refuses the key, so the
// manifest doesn't carry it yet); (2) drop the local `SpawnOutside` type for the SDK's; nothing else changes.
import { BAGUETTE } from "../shared/protocol";

export interface StreamRequest { program: string; args: readonly string[] }
export interface ExitStatus { code: number | null; signal: string | null }
export interface StreamHandle {
  stdout: ReadableStream<Uint8Array>;
  stdin: WritableStream<Uint8Array>;
  stop(): Promise<void>;
  /** How the run ended, as L8's `outside.spawn` gives it: `{ code, signal }` (the code is null when a signal ended it). Optional until the call is in the SDK. */
  exited?: Promise<ExitStatus>;
}
export type StartStream = (request: StreamRequest) => Promise<StreamHandle>;

/** The call as L8 named it. */
export type SpawnCall = (program: string, args?: readonly string[], opts?: { name?: string; env?: Readonly<Record<string, string>>; restart?: unknown }) => Promise<{ name: string; stdout: ReadableStream<Uint8Array>; stdin: WritableStream<Uint8Array>; exited?: Promise<ExitStatus> }>;
export interface SpawnOutside { spawn?: unknown; stop(name: string): Promise<void> }

export const CANT_STREAM_YET = "this MOSS can't run the stream yet";
/** A re-attach to a live run loses the avcC config and the key frame, so every `open` asks for a fresh run (`restart: true`).
 *  The name the stream runs under: the manifest's `spawns` entry names it, and `stop` ends it by it. */
export const SPAWN_NAME = "stream";
/** The `host.outside.spawns` entry to add to `moss.json` when the schema takes it. */
export const SPAWNS_ENTRY = { name: SPAWN_NAME, program: BAGUETTE } as const;

export function makeStartStream(outside: SpawnOutside): StartStream {
  return async (request) => {
    if (typeof outside.spawn !== "function") throw new Error(CANT_STREAM_YET);
    const spawn = outside.spawn.bind(outside) as SpawnCall;
    const child = await spawn(request.program, request.args, { name: SPAWN_NAME, restart: true });
    return { stdout: child.stdout, stdin: child.stdin, stop: () => outside.stop(SPAWN_NAME), ...(child.exited !== undefined ? { exited: child.exited } : {}) };
  };
}
