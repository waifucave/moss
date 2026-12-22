import { createSocket } from "node:dgram";

const given = new Set<number>();

/**
 * A UDP port on loopback for an engine this test starts a moment later (and again after a restart). It lies below every range a system
 * hands out by itself (Linux from 32768, macOS and Windows from 49152): a port asked of the system and given back can go to the next socket
 * anything opens, and the first engine's sidecar opens several, so the second engine then found its port taken
 * ("the link sidecar didn't start: bind the iroh endpoint").
 */
export async function freePort(): Promise<number> {
  for (let i = 0; i < 200; i++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000);
    if (given.has(port)) continue;
    const sock = createSocket("udp4");
    const free = await new Promise<boolean>((r) => {
      sock.once("error", () => r(false));
      sock.bind(port, "127.0.0.1", () => r(true));
    });
    await new Promise<void>((r) => { try { sock.close(() => r()); } catch { r(); } });
    if (free) { given.add(port); return port; }
  }
  throw new Error("no free UDP port between 20000 and 29999");
}
