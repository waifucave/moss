// Makes many connections from Chromium's own network process, each a new one, and writes down how many weren't made and why. `../browser-ports.test.ts`
// runs it on Windows. Every request is answered with a reset by a server of its own here: so its port is free again at once, and a request that got as far as
// the server fails in another word than one whose connection was never made.
import { app, net } from "electron";
import { createServer, type Server } from "node:net";
import { writeFileSync } from "node:fs";
import { disabledFeatures } from "@waifucave/moss-app-release/chromium-features";

const out = process.env.MOSS_PORTS_OUT ?? "", wanted = Number(process.env.MOSS_PORTS_N ?? "3000");
/** Chromium opens six connections to a place at a time: so many places, all on this computer. */
const PLACES = 24;

// As both apps do it, at the same point of their start (`src/main/index.ts`).
const without = disabledFeatures(app.commandLine.getSwitchValue("disable-features"));
if (without !== undefined) app.commandLine.appendSwitch("disable-features", without);

void app.whenReady().then(async () => {
  const from: number[] = [], said: Record<string, number> = {};
  const servers: Server[] = [], ports: number[] = [];
  for (let i = 1; i <= PLACES; i++) {
    const s = createServer((c) => {
      c.on("error", () => undefined);
      c.once("data", () => { from.push(c.remotePort ?? 0); c.resetAndDestroy(); });
    });
    await new Promise<void>((r) => s.listen(0, `127.0.0.${i}`, () => r()));
    servers.push(s);
    ports.push((s.address() as { port: number }).port);
  }
  const t0 = Date.now();
  let next = 0;
  const one = async (): Promise<void> => {
    for (let n = next++; n < wanted; n = next++) {
      const at = n % PLACES;
      const word = await net.fetch(`http://127.0.0.${at + 1}:${ports[at]}/${n}`, { cache: "no-store" }).then((r) => `answered ${r.status}`, (e: unknown) => /ERR_[A-Z_]+/.exec(String(e))?.[0] ?? String(e));
      said[word] = (said[word] ?? 0) + 1;
    }
  };
  await Promise.all(Array.from({ length: PLACES * 6 }, one));
  // How many had a port near the one before: all but all where Windows gives them in turn, next to none where they are drawn.
  let inTurn = 0;
  for (let i = 1; i < from.length; i++) if (Math.abs(from[i]! - from[i - 1]!) <= 8) inTurn++;
  writeFileSync(out, JSON.stringify({ chromium: process.versions.chrome, wanted, reached: from.length, said, ms: Date.now() - t0, highest: from.reduce((a, b) => Math.max(a, b), 0), inTurn: from.length > 1 ? Math.round((100 * inTurn) / (from.length - 1)) : 0 }));
  for (const s of servers) s.close();
  app.exit(0);
}).catch((e: unknown) => { writeFileSync(out, JSON.stringify({ fatal: String(e) })); app.exit(1); });
app.on("window-all-closed", () => undefined);
