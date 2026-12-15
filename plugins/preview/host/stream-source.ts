// WHERE THE STREAM COMES FROM: the one file that knows how a program's bytes reach the host half. Nothing else in the plugin does.
// It uses the engine's `api.outside.spawn` (the program is the manifest's `host.outside.spawns` entry: no port, no token) and
// `api.outside.stop(name)`. `spawn` asks for a fresh run every time (`restart: true`): attaching to a live run loses the avcC config and the
// key frame, and the panel would wait for ever.
import type { OutsideApi, OutsideExit } from "@waifucave/moss-plugin-sdk";
import { BAGUETTE } from "../shared/protocol";

export interface StreamRequest { program: string; args: readonly string[] }
export interface StreamHandle {
  stdout: ReadableStream<Uint8Array>;
  stdin: WritableStream<Uint8Array>;
  stop(): Promise<void>;
  /** How the run ended: its code and signal, or (the attachment cut short) neither and `why`. */
  exited: Promise<OutsideExit>;
}
export type StartStream = (request: StreamRequest) => Promise<StreamHandle>;

export type SpawnOutside = Pick<OutsideApi, "spawn" | "stop">;

/** The name the stream runs under: the manifest's `spawns` entry names it, and `stop` ends it by it. */
export const SPAWN_NAME = "stream";
/** The `host.outside.spawns` entry of `moss.json`. */
export const SPAWNS_ENTRY = { name: SPAWN_NAME, program: BAGUETTE } as const;

export function makeStartStream(outside: SpawnOutside): StartStream {
  return async (request) => {
    const child = await outside.spawn(request.program, request.args, { name: SPAWN_NAME, restart: true });
    return { stdout: child.stdout, stdin: child.stdin, exited: child.exited, stop: () => outside.stop(SPAWN_NAME) };
  };
}
