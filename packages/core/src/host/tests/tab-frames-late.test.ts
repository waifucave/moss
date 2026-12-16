// A tab's last picture is never lost to a rate limit (lane HS, the late-picture rows). The page in the background host sends a
// picture for each of its paints, and a page that has just finished drawing paints twice in a row and then not again: the
// picture a window's panel ends on must be the second one, however close it came after the first. Before, the engine took
// the first and dropped the second for the 30 pictures a second limit (`accept`'s "dropped"), and with nothing painted after,
// no later picture ever replaced it: the panel stayed on the page as it was a moment before (white, for a page that was still
// drawing).
import { describe, expect, test } from "bun:test";
import type { MossConn } from "../../ipc/moss";
import { EngineTabFrames } from "../tab-frames";

function hostConn(): MossConn {
  return {
    connId: 7, role: "app", caller: { kind: "user", client: "app" } as MossConn["caller"], features: ["browser"], clientName: "host",
    surface: "host", program: "host", areas: new Set(), follows: new Map(),
    send: () => "1", notify: () => undefined,
  };
}

/** A JPEG header the engine's reader takes (SOI, a SOF0 naming the size), with one more byte that tells the pictures apart. */
function jpeg(width: number, height: number, tag: number): string {
  const b = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, tag]);
  return Buffer.from(b).toString("base64");
}
const tagOf = (data: string): number => Buffer.from(data, "base64").at(-1)!;

function world() {
  let now = 1_000;
  const host = hostConn();
  const asked: { stream: string; on: boolean }[] = [];
  const frames = new EngineTabFrames({
    connections: () => [host],
    ask: async (_c, _m, p) => { const c = (p as { command: { stream: string; on: boolean } }).command; asked.push({ stream: c.stream, on: c.on }); return { ok: true }; },
    viewport: () => ({ width: 800, height: 600 }),
    now: () => now,
  });
  const got: number[] = [];
  const off = frames.subscribe("t1", (f) => got.push(tagOf(f.data)));
  const stream = () => asked.filter((a) => a.on).at(-1)!.stream;
  const send = (tag: number) => frames.accept(host, { stream: stream(), seq: tag, format: "jpeg", width: 800, height: 600, data: jpeg(800, 600, tag), at: tag });
  return { frames, got, off, send, advance: (ms: number) => { now += ms; } };
}

/** Until `ok()` holds, polled for up to `ms` real milliseconds (a late picture may go out on a timer). */
async function within(ms: number, ok: () => boolean): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (ok()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return ok();
}

describe("a tab's last picture", () => {
  test("two paints 10 ms apart, then nothing: the window's reader ends on the second picture", async () => {
    const w = world();
    expect(w.send(1)).toBe("taken");
    w.advance(10);
    w.send(2);
    w.advance(1000);
    expect(await within(500, () => w.got.at(-1) === 2)).toBe(true);
  });

  test("the same pair, and a view opened after it (the panel shown again) is given the second picture, not the first", async () => {
    const w = world();
    w.send(1);
    w.advance(10);
    w.send(2);
    w.advance(1000);
    expect(await within(500, () => tagOf(w.frames.latest("t1")?.data ?? "AA==") === 2)).toBe(true);
    const later: number[] = [];
    w.frames.subscribe("t1", (f) => later.push(tagOf(f.data)));
    expect(later).toEqual([2]);
  });

  test("a waiting picture goes with its stream: once the last reader has left it is delivered to nobody", async () => {
    const w = world();
    w.send(1);
    w.advance(10);
    w.send(2);
    w.off();
    w.advance(1000);
    await new Promise((r) => setTimeout(r, 100));
    expect(w.got).toEqual([1]);
  });

  test("a newer picture replaces the waiting one: of three paints close together the readers end on the third", async () => {
    const w = world();
    w.send(1);
    w.advance(5);
    w.send(2);
    w.advance(5);
    w.send(3);
    w.advance(1000);
    expect(await within(500, () => w.got.at(-1) === 3)).toBe(true);
    expect(w.got).not.toContain(2);
  });
});
