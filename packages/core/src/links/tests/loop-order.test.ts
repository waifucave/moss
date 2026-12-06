// What a runtime does after its loop was stalled while a timer fell due AND a peer's bytes arrived: which runs first. The liveness check
// (`Session.tick`) must not read this engine's own stall as the peer's silence, and the answer decides whether `lateMs` alone is enough
// (bytes first: the stalled loop reads them before the check) or the late check must wait (timers first). Printed, so a run's log says
// what this runtime does; the test only requires that both ran.
import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import net from "node:net";

describe.skipIf(process.platform === "win32")("a stalled loop's due timer and pending bytes", () => {
  test("both run after the stall; the order is printed", async () => {
    const order: string[] = [];
    const t0 = Date.now();
    const at = () => Date.now() - t0;
    const server = net.createServer((s) => { s.on("data", () => order.push(`data@${at()}`)); s.on("error", () => undefined); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as net.AddressInfo).port;
    // Another process writes while this loop is stalled.
    const child = spawn(process.execPath, ["-e", `const s=require("node:net").connect(${port},"127.0.0.1",()=>{setTimeout(()=>{s.write("ping");setTimeout(()=>s.destroy(),300)},700)})`], { stdio: "ignore" });
    try {
      await new Promise((r) => setTimeout(r, 200));
      setTimeout(() => order.push(`timer@${at()}`), 50);
      const s = Date.now();
      while (Date.now() - s < 1_200) { /* the stall */ }
      await new Promise((r) => setTimeout(r, 400));
      console.log(`loop order after a 1.2 s stall (timer due during it, bytes arrived during it): ${order.map((x) => x.split("@")[0]).join(" then ")}`);
      expect(order.some((x) => x.startsWith("data"))).toBe(true);
      expect(order.some((x) => x.startsWith("timer"))).toBe(true);
    } finally {
      child.kill();
      server.close();
    }
  }, 15_000);
});
