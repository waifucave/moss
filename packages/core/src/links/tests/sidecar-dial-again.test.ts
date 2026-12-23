// A dial under way when this side's own link process ends (a crash, a changed relay) is asked again of the process that takes its place, within the dial's
// own time: the peer never answered it, so nothing about the peer is known, and a person's press in that moment is answered, not told "can't be reached".
// The link process here is a stand-in that speaks its pipe's frames; the real one is killed in sidecar.test.ts (S6.7).
import { afterEach, describe, expect, test } from "bun:test";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { DeviceKey } from "../../identity/device-key";
import { toHex } from "../../identity/bytes";
import { FrameReader, frame } from "../frames";
import { type SidecarProcess, SidecarWire } from "../sidecar-wire";
import { ALPN_LINK } from "../wire";

const wires: SidecarWire[] = [];
afterEach(async () => { for (const w of wires.splice(0)) await w.close(); });

type Msg = Record<string, unknown>;
/** A stand-in link process: ready at once under `key`, and `on` answers what it is asked. */
function standIn(key: DeviceKey, on: (m: Msg, say: (m: Msg) => void, die: () => void) => void): SidecarProcess {
  const reader = new FrameReader(1 << 20);
  let out: ReadableStreamDefaultController<Uint8Array>;
  let exit: (code: number) => void = () => undefined;
  const exited = new Promise<number>((r) => { exit = r; });
  const stdout = new ReadableStream<Uint8Array>({ start: (c) => { out = c; } });
  const say = (m: Msg) => out.enqueue(frame(Buffer.concat([Buffer.from([0]), Buffer.from(JSON.stringify(m))])));
  let gone = false;
  const die = () => { if (gone) return; gone = true; out.close(); exit(1); };
  return {
    stdout, exited, kill: die,
    write: (b: Uint8Array) => {
      for (const f of reader.push(b)) {
        if (f[0] !== 0 || gone) continue;
        const m = JSON.parse(Buffer.from(f.subarray(1)).toString()) as Msg;
        if (m.op === "init") say({ ev: "ready", publicKey: toHex(key.publicKey), relay: null });
        else if (m.op === "shutdown") die();
        else on(m, say, die);
      }
    },
  } as unknown as SidecarProcess;
}

const start = async (on: (nth: number, m: Msg, say: (m: Msg) => void, die: () => void) => void) => {
  const key = await DeviceKey.loadOrCreate(new MemorySecretStore());
  let n = 0;
  const wire = await SidecarWire.start({ key, relay: "disabled", n0Lookup: false, restartBackoffMs: [20], spawn: () => { const nth = ++n; return standIn(key, (m, say, die) => on(nth, m, say, die)); } });
  wires.push(wire);
  return { wire, started: () => n };
};
const peer = new Uint8Array(32).fill(7);

describe("a dial under way when this side's link process ends", () => {
  test("is asked again of the next process, in the time that is left, and answered by it", async () => {
    const asked: Array<[number, number]> = [];
    const { wire, started } = await start((nth, m, say, die) => {
      if (m.op !== "dial") return;
      asked.push([nth, m.timeoutMs as number]);
      if (nth === 1) die();
      else say({ ev: "dialed", id: m.id, conn: 1, path: { kind: "direct" } });
    });
    const conn = await wire.dial({ key: peer }, { alpn: ALPN_LINK, timeoutMs: 5000 });
    expect(toHex(conn.peerKey)).toBe(toHex(peer));
    expect(started()).toBe(2);
    expect(asked.map(([nth]) => nth)).toEqual([1, 2]);
    expect(asked[1]![1]).toBeLessThan(asked[0]![1]);
  });

  test("a peer's own refusal is told at once and not asked again", async () => {
    let dials = 0;
    const { wire } = await start((_, m, say) => { if (m.op === "dial") { dials++; say({ ev: "dialFailed", id: m.id, error: "no path" }); } });
    await expect(wire.dial({ key: peer }, { alpn: ALPN_LINK, timeoutMs: 5000 })).rejects.toThrow("no path");
    expect(dials).toBe(1);
  });

  test("ends within its own time when every process goes, and when the wire is closed", async () => {
    const { wire } = await start((_, m, __, die) => { if (m.op === "dial") die(); });
    const t0 = performance.now();
    await expect(wire.dial({ key: peer }, { alpn: ALPN_LINK, timeoutMs: 300 })).rejects.toThrow();
    expect(performance.now() - t0).toBeLessThan(2000);
    const late = wire.dial({ key: peer }, { alpn: ALPN_LINK, timeoutMs: 10_000 }).then(() => "answered", (e: Error) => e.message);
    await wire.close();
    expect(await late).toMatch(/closed|gone/);
  });
});
