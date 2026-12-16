// What a link's path is called in the log: Tailscale's addresses are "tailscale", whatever the sidecar calls them; and the log says it once per
// change of path (never per ping), with the first up and the way back told apart.
import { afterEach, describe, expect, test } from "bun:test";
import { SystemClock } from "../../clock/system-clock";
import { isTailscaleAddress, pathLabel, viewPath } from "../path-label";
import { makeLinkCluster } from "../testing";

describe("the label of a path", () => {
  test("100.64.0.0/10 and fd7a:115c:a1e0::/48 are Tailscale's; the edges, a private address, a public one and a relay are not", () => {
    for (const a of ["100.64.0.1:4000", "100.100.5.9:4000", "100.127.255.254:1", "[fd7a:115c:a1e0::1]:4000", "[fd7a:115c:a1e0:ab12::7]:443", "fd7a:115c:a1e0:1::2"]) expect([a, isTailscaleAddress(a)]).toEqual([a, true]);
    for (const a of ["100.63.255.255:1", "100.128.0.1:1", "192.168.1.5:4000", "10.0.0.2:1", "8.8.8.8:443", "[fd7a:115c:a1e1::1]:4000", "[fd00::1]:4000", "[2001:db8::1]:4000", "100.64.0.1.2:1"]) expect([a, isTailscaleAddress(a)]).toEqual([a, false]);
  });

  test("the label: the sidecar's lan or direct, tailscale for its addresses (whatever kind the sidecar gave), relay for a relay", () => {
    expect(pathLabel({ kind: "direct", addr: "100.101.102.103:5000" })).toBe("tailscale");
    expect(pathLabel({ kind: "lan", addr: "[fd7a:115c:a1e0::9]:5000" })).toBe("tailscale");
    expect(pathLabel({ kind: "lan", addr: "192.168.1.5:5000" })).toBe("lan");
    expect(pathLabel({ kind: "direct", addr: "8.8.8.8:5000" })).toBe("direct");
    expect(pathLabel({ kind: "direct" })).toBe("direct");
    expect(pathLabel({ kind: "relay" })).toBe("relay");
  });
});

describe("the path the apps are told", () => {
  test("a Tailscale address is `direct` in the view, never `lan`; a private v4 or a link-local address is still `lan`", () => {
    expect(viewPath({ kind: "lan", addr: "[fd7a:115c:a1e0::1]:4000" })).toBe("direct");
    expect(viewPath({ kind: "direct", addr: "100.64.1.2:4000" })).toBe("direct");
    expect(viewPath({ kind: "lan", addr: "100.64.1.2:4000" })).toBe("direct");
    expect(viewPath({ kind: "lan", addr: "192.168.1.5:4000" })).toBe("lan");
    expect(viewPath({ kind: "lan", addr: "[fe80::1]:4000" })).toBe("lan");
    expect(viewPath({ kind: "direct", addr: "8.8.8.8:4000" })).toBe("direct");
    expect(viewPath({ kind: "relay" })).toBe("relay");
  });
});

const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of closers.splice(0)) await c(); });
async function waitFor(cond: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 10)); }
}

describe("the log line when a link comes up", () => {
  test("once per change of path, not per round trip: first up, a changed path, and back after a loss", async () => {
    const lines: string[] = [];
    const c = await makeLinkCluster(["studio", "laptop"], { clock: new SystemClock(), perDevice: { studio: { log: (l: string) => void lines.push(l) } } });
    closers.push(() => c.close());
    const [studio, laptop] = [c.devices.get("studio")!, c.devices.get("laptop")!];
    await studio.transport.connect(laptop.id);
    await waitFor(() => lines.some((l) => l.includes("link up with laptop")));
    expect(lines.filter((l) => l.includes("link up with"))).toEqual(["links: link up with laptop via lan (first up)"]);
    // Round trips change and the path stays: no new line.
    for (const rtt of [2, 3, 4, 5]) { c.net.setPath(studio.key.publicKey, laptop.key.publicKey, { kind: "lan", rttMs: rtt }); await new Promise((r) => setTimeout(r, 5)); }
    expect(lines.filter((l) => l.includes("link up with"))).toHaveLength(1);
    // The path becomes a Tailscale address (the sidecar called it direct): one line, named honestly.
    c.net.setPath(studio.key.publicKey, laptop.key.publicKey, { kind: "direct", rttMs: 9, addr: "100.80.1.2:4000" });
    await waitFor(() => lines.some((l) => l.includes("via tailscale")));
    expect(lines.filter((l) => l.includes("link up with"))).toEqual(["links: link up with laptop via lan (first up)", "links: link up with laptop via tailscale (path changed)"]);
    // The apps' view of it: direct, whatever the sidecar called the Tailscale address.
    expect(studio.transport.links().find((l) => l.peer === laptop.id)?.path).toBe("direct");
    c.net.setPath(studio.key.publicKey, laptop.key.publicKey, { kind: "lan", rttMs: 9, addr: "[fd7a:115c:a1e0::5]:4000" });
    await waitFor(() => studio.transport.links().find((l) => l.peer === laptop.id)?.path === "direct" && lines.filter((l) => l.includes("link up with")).length >= 2);
    expect(studio.transport.links().find((l) => l.peer === laptop.id)?.path).toBe("direct");
    c.net.setPath(studio.key.publicKey, laptop.key.publicKey, { kind: "lan", rttMs: 3, addr: "192.168.1.9:4000" });
    await waitFor(() => studio.transport.links().find((l) => l.peer === laptop.id)?.path === "lan");
    // A loss, then back: told once, with how long.
    c.net.partition(laptop.key.publicKey);
    await waitFor(() => !studio.transport.links().some((l) => l.up), 20_000);
    c.net.heal(laptop.key.publicKey);
    await studio.transport.connect(laptop.id).catch(() => undefined);
    await waitFor(() => lines.some((l) => /back after \d+ s\)$/.test(l)), 20_000);
    expect(lines.filter((l) => l.includes("back after"))).toHaveLength(1);
    // Nothing but computer names, a path kind and numbers.
    for (const l of lines.filter((x) => x.includes("link up with"))) expect(l).toMatch(/^links: link up with laptop via (lan|direct|relay|tailscale) \((first up|path changed|back after \d+ s)\)$/);
  }, 60_000);
});
