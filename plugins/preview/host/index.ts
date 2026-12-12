// The host half of the device preview. Not implemented yet.
import type { StartStream } from "./stream-source";
import type { Device, Done, OpenAnswer, PicturePoint, PictureSwipe, StatusAnswer } from "../shared/protocol";

export interface PreviewHostApi {
  outside: { run(program: string, args?: readonly string[], opts?: unknown): Promise<{ code: number | null; stdout: string; stderr: string }>; stop(name: string): Promise<void>; spawn?: unknown };
  streams: { open(name: string, options?: { meta?: Record<string, unknown> }): Promise<WritableStream<Uint8Array>> };
  downloads: { status(name: string): Promise<{ state: "absent" | "fetching" | "ready" | "failed"; size: number; got?: number; error?: string }>; fetch(name: string): Promise<{ base: string }> };
}

const no = (): never => { throw new Error("not implemented"); };

export class PreviewHost {
  constructor(_api: PreviewHostApi, _deps: { startStream?: StartStream } = {}) {}
  status(): Promise<StatusAnswer> { return no(); }
  fetchTool(): Promise<unknown> { return no(); }
  boot(_a: unknown): Promise<Done> { return no(); }
  install(_a: unknown): Promise<Done> { return no(); }
  launch(_a: unknown): Promise<Done> { return no(); }
  open(_a: unknown): Promise<OpenAnswer> { return no(); }
  close(_a: unknown): Promise<void> { return no(); }
  tap(_a: PicturePoint | unknown): Promise<Done> { return no(); }
  swipe(_a: PictureSwipe | unknown): Promise<Done> { return no(); }
  type(_a: unknown): Promise<Done> { return no(); }
}
export type { Device };
export function start(_api: unknown): void {}
export function stop(): void {}
export const ui = {};
