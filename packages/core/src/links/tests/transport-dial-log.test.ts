// What a link says while it can't reach a paired computer: one line when a dial first fails (with the wire's own reason),
// one when the reason changes, one when the link is back; never one per attempt.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FileDeviceRegistry } from "../../devices/registry";
import { MemoryNetwork } from "../memory-wire";
import { makeDeviceKey, recordFor } from "../testing";
import { dialFailureKind, MossLinkTransport } from "../transport";
import { WireOffline, type DialOptions, type DialTarget, type WireConn, type WireEndpoint } from "../wire";

const clock = new SystemClock();
let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

/** A wire that fails every dial with `failWith` while it is set, and dials for real once it is cleared. */
function failing(inner: WireEndpoint): WireEndpoint & { failWith: string | undefined; dials: number } {
  const w = {
    failWith: "no addressing information for the remote (attempt 1)" as string | undefined,
    dials: 0,
    publicKey: inner.publicKey,
    dial(target: DialTarget, opts: DialOptions): Promise<WireConn> {
      w.dials++;
      if (w.failWith !== undefined) return Promise.reject(new WireOffline(w.failWith.replace(/\d+/, String(w.dials))));
      return inner.dial(target, opts);
    },
    onIncoming: inner.onIncoming.bind(inner),
    networkChanged: inner.networkChanged.bind(inner),
    close: inner.close.bind(inner),
  };
  return w;
}

async function pair() {
  const net = new MemoryNetwork();
  const ka = await makeDeviceKey();
  const kb = await makeDeviceKey();
  const reg = async (k: typeof ka, name: string) => FileDeviceRegistry.open({ home: mkdtempSync(join(tmpdir(), "moss-h-dial-log-")), key: k, clock, self: { name } });
  const ra = await reg(ka, "a");
  const rb = await reg(kb, "b");
  await ra.add({ ...recordFor(kb, "b"), runsCore: true }, { via: "terminal" });
  await rb.add({ ...recordFor(ka, "a"), runsCore: true }, { via: "terminal" });
  const wa = failing(net.endpoint(ka.publicKey));
  const keyOf = new Map([[ka.id, ka.publicKey], [kb.id, kb.publicKey]]);
  const directory = { target: (id: string) => ({ key: keyOf.get(id)! }) };
  const lines: string[] = [];
  const ta = new MossLinkTransport({ self: ka.id, wire: wa, registry: ra, directory, clock, redialBackoffMs: [0, 20], failFastMs: 0, log: (l) => lines.push(l) });
  const tb = new MossLinkTransport({ self: kb.id, wire: net.endpoint(kb.publicKey), registry: rb, directory, clock, log: () => undefined });
  stops.push(() => ta.close(), () => tb.close());
  tb.handle("who", () => "b");
  return { ka, kb, ta, tb, wa, lines };
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

describe("a link that can't reach a paired environment says why, once", () => {
  test("the first failure with the wire's reason, a changed reason once, and back online once; nothing per attempt", async () => {
    const { kb, ta, wa, lines } = await pair();
    const mine = () => lines.filter((l) => l.startsWith(`links: ${kb.id}:`));
    await ta.connect(kb.id).catch(() => undefined);
    await waitFor(() => wa.dials >= 6);
    // Six failed dials with the same reason (only the attempt's number differs): one line, naming the wire's reason.
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toContain("a dial failed (");
    expect(mine()[0]).toContain("no addressing information for the remote");
    wa.failWith = "no path answered in time (try 1)";
    const at = wa.dials;
    await waitFor(() => wa.dials >= at + 5);
    expect(mine()).toHaveLength(2);
    expect(mine()[1]).toContain("dials now fail differently (");
    expect(mine()[1]).toContain("no path answered in time");
    wa.failWith = undefined;
    await waitFor(() => ta.link(kb.id).up);
    await waitFor(() => mine().length === 3);
    expect(mine()[2]).toMatch(/online again \(this side's dial\) after \d+ failed dials over [\d.]+ s/);
    expect(await ta.link(kb.id).request<string>("who", null)).toBe("b");
    // Nothing more is said while the link stays up.
    await Bun.sleep(100);
    expect(mine()).toHaveLength(3);
  });

  test("two reasons that alternate are each said once, not once per attempt", async () => {
    const { kb, ta, wa, lines } = await pair();
    const mine = () => lines.filter((l) => l.startsWith(`links: ${kb.id}:`));
    const reasons = ["no path answered in time (try 1)", "no addressing information for the remote (attempt 1)"];
    const dial = wa.dial.bind(wa);
    wa.dial = (target, opts) => {
      wa.failWith = reasons[wa.dials % 2];
      return dial(target, opts);
    };
    await ta.connect(kb.id).catch(() => undefined);
    await waitFor(() => wa.dials >= 12);
    expect(mine()).toHaveLength(2);
    expect(mine().filter((l) => l.includes("no path answered in time"))).toHaveLength(1);
    expect(mine().filter((l) => l.includes("no addressing information"))).toHaveLength(1);
  });

  test("a failure's kind ignores the numbers it carries (addresses, ports, timings)", () => {
    expect(dialFailureKind(new Error("no path reached the peer (connect 127.0.0.1:50211 after 5000 ms)"))).toBe(dialFailureKind(new Error("no path reached the peer (connect 127.0.0.1:61002 after 4999 ms)")));
    expect(dialFailureKind(new Error("no path answered in time"))).not.toBe(dialFailureKind(new Error("no addressing information")));
  });
});
