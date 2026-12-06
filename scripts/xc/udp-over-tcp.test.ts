// The default mode's shims (udp-over-tcp.ts) with a plain loopback TCP relay standing in for the ssh forward: datagrams go
// from a UDP client through entry → relay → exit to a UDP echo server and back; the relay dropped (every connection cut,
// as when the forward is cancelled) stops them, and once it is open again they flow again on the same addresses. The ssh
// path itself is not proven here (no ssh login to this Mac is set up, and none is made).
import { afterEach, expect, test } from "bun:test";
import { createSocket, type Socket } from "node:dgram";
import { createServer } from "node:net";
import { entry, exit, frame, tcpRelay, unframe, type Shim } from "./udp-over-tcp";

const open: { close(): void }[] = [];
afterEach(() => { for (const x of open.splice(0)) { try { x.close(); } catch { /* closed */ } } });

const freeTcp = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const a = s.address() as { port: number }; s.close(() => resolve(a.port)); }); });
const udpSocket = (port = 0) => new Promise<{ s: Socket; port: number }>((resolve) => { const s = createSocket("udp4"); s.bind(port, "127.0.0.1", () => resolve({ s, port: s.address().port })); });
const freeUdp = async () => { const { s, port } = await udpSocket(); await new Promise<void>((r) => s.close(() => r())); return port; };

test("frames: whole datagrams out of any split of the stream", () => {
  const a = Buffer.from("first"), b = Buffer.alloc(1200, 7);
  const all = Buffer.concat([frame(a), frame(b)]);
  for (const cut of [0, 1, 2, 5, 7, 8, all.length - 1]) {
    const one = unframe(all.subarray(0, cut));
    const two = unframe(Buffer.concat([one.rest, all.subarray(cut)]));
    expect([...one.frames, ...two.frames].map((f) => f.toString("hex"))).toEqual([a.toString("hex"), b.toString("hex")]);
  }
});

test("datagrams through entry → a dropped and reopened TCP relay → exit and back", async () => {
  // The far engine: a UDP echo on its own port.
  const echo = await udpSocket();
  open.push(echo.s);
  echo.s.on("message", (m, r) => echo.s.send(Buffer.concat([Buffer.from("echo:"), m]), r.port, r.address));
  const near = await freeUdp(), relayFrom = await freeTcp(), relayTo = await freeTcp();
  const ex: Shim = await exit(relayTo, echo.port);
  open.push(ex);
  const en: Shim = await entry(near, relayFrom);
  open.push(en);
  let relay = await tcpRelay(relayFrom, relayTo);
  open.push(relay);
  // The near engine: a UDP client dialing the entry as if it were the far engine.
  const client = await udpSocket();
  open.push(client.s);
  const heard: string[] = [];
  client.s.on("message", (m) => heard.push(m.toString()));
  const ping = async (text: string, waitMs = 1_500) => {
    client.s.send(Buffer.from(text), near, "127.0.0.1");
    for (let i = 0; i < waitMs / 25; i++) { if (heard.includes(`echo:${text}`)) return true; await Bun.sleep(25); }
    return false;
  };
  expect(await ping("one")).toBe(true);
  expect(await ping("two")).toBe(true);
  // The forward dropped: nothing gets through, and nothing hangs.
  relay.close();
  expect(await ping("lost", 500)).toBe(false);
  // The forward back on the same port: the entry connects again on the next datagram.
  relay = await tcpRelay(relayFrom, relayTo);
  open.push(relay);
  let back = false;
  for (let i = 0; i < 10 && !back; i++) back = await ping(`back-${i}`, 300);
  expect(back).toBe(true);
});

test("only loopback, and only ports 1024-65535", async () => {
  await expect(entry(80, 50_000)).rejects.toThrow();
  await expect(exit(50_000, 70_000)).rejects.toThrow();
});
