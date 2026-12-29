// MOSS Code's way to the computers in use: the app's door for parts (`useCore`), which serves these calls to MOSS's own parts alone (tree-calls.ts).
import type { Work, Worker, WorkPicture, WorkPort } from "./work";

interface Door { call(method: string, params?: unknown): Promise<any>; on(event: string, fn: (e: Record<string, unknown>) => void): () => void }

/** An answer's picture as a window draws it: inert pixels of a JPEG the engine made, and nothing else. */
export function pictureOf(image: unknown): WorkPicture | undefined {
  const i = image as { number?: unknown; width?: unknown; height?: unknown; data?: unknown } | undefined;
  if (typeof i?.number !== "number" || typeof i.width !== "number" || typeof i.height !== "number" || !(i.width > 0) || !(i.height > 0) || typeof i.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(i.data)) return undefined;
  return { number: i.number, width: i.width, height: i.height, url: `data:image/jpeg;base64,${i.data}` };
}

export function workPort(core: Door): WorkPort {
  const named = ({ bot, session }: Worker): Worker => ({ ...(bot === undefined ? {} : { bot }), ...(session === undefined ? {} : { session }) });
  // (A call that failed or took too long says nothing about who is at work: only an engine that is gone does.)
  const done = (call: Promise<unknown>): Promise<boolean> => call.then(() => true, () => false);
  return {
    works: () => core.call("screen.works", {}).then((r: { list?: Work[] } | undefined) => r?.list ?? [], (err: unknown) => (/isn't running/.test(String((err as Error | undefined)?.message)) ? [] : undefined)),
    picture: (who, computer, after) => core.call("screen.work", { ...named(who), computer, after }).then((r: { image?: unknown } | undefined) => pictureOf(r?.image), () => undefined),
    changed: (fn) => core.on("screen_work_changed", (e) => fn(e as unknown as Worker & { computer: string; now: Work | null })),
    take: (who, computer, stream) => done(core.call("screen.take", { ...named(who), computer, stream })),
    giveBack: (who, computer) => done(core.call("screen.giveBack", { ...named(who), computer })),
  };
}
