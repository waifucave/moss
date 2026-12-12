// WHERE THE STREAM COMES FROM: the one file that knows how a program's bytes reach the host half. Nothing else in the plugin does.
// It will use the engine's `api.outside.spawn` (lead L8's call: `spawn(program, args?, { name?, env?, restart? })` answers
// `{ name, stdout, stdin }`) once that is in the SDK; until then it checks the call is there and says so in plain words when it isn't.
// Not implemented yet.
export interface StreamRequest { program: string; args: readonly string[] }
export interface StreamHandle {
  stdout: ReadableStream<Uint8Array>;
  stdin: WritableStream<Uint8Array>;
  stop(): Promise<void>;
}
export type StartStream = (request: StreamRequest) => Promise<StreamHandle>;
export interface SpawnOutside { spawn?: unknown; stop(name: string): Promise<void> }
export const CANT_STREAM_YET = "this MOSS can't run the stream yet";
export const SPAWN_NAME = "stream";
export const SPAWNS_ENTRY = { name: "", program: "" };
export function makeStartStream(_outside: SpawnOutside): StartStream {
  return async () => {
    throw new Error("not implemented");
  };
}
