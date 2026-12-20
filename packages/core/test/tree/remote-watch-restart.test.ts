// Lane XC (early mounts): another computer's engine restarting brings its link up before its folder tree. A watch that
// asked again at the link-up was turned away then ("still starting") and was never asked again: it heard nothing more
// until the link next dropped. Its computer node's hello, once it is up, now asks again.
import { afterEach, expect, test } from "bun:test";
import { ContractError } from "../../src/contracts/common";
import { SystemClock } from "../../src/clock/system-clock";
import { makeLinkCluster } from "../../src/links/testing";
import { RemoteHolder } from "../../src/tree/remote";
import type { TreeWatchEvent } from "../../src/tree/watch";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function until(ok: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

test("a watch turned away while the other environment was starting subscribes again at its hello, and hears a resync", async () => {
  const c = await makeLinkCluster(["studio", "laptop"], { clock: new SystemClock() });
  closers.push(() => c.close());
  const studio = c.devices.get("studio")!;
  const laptop = c.devices.get("laptop")!;
  let asked = 0;
  const serveWatch = () => laptop.transport.handle("tree.watch", () => ({ watchId: `w${++asked}` }));
  let offWatch = serveWatch();
  const holder = new RemoteHolder({ transport: studio.transport, device: laptop.id, computer: () => "Laptop" });
  const events: TreeWatchEvent[] = [];
  await holder.watch("home/Laptop/proj", { as: { kind: "user", client: "app" } }, (e) => events.push(e));
  expect(asked).toBe(1);

  // Laptop's engine restarts: its link comes back before its folder tree does.
  offWatch();
  laptop.transport.startingUntil(new Promise(() => {}));
  c.net.partition(studio.key.publicKey, laptop.key.publicKey);
  await until(() => studio.transport.links().every((l) => !l.up), "the link down");
  c.net.heal(studio.key.publicKey, laptop.key.publicKey);
  for (let i = 0; i < 200; i++) {
    if (await studio.transport.connect(laptop.id).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  await until(() => events.length === 1, "the resync at the link-up");
  expect(asked).toBe(1);

  // Its computer node comes up and says hello: the watch asks again, and hears a resync.
  offWatch = serveWatch();
  (await laptop.transport.connect(studio.id)).notify("computer.hello", { name: "Laptop" });
  await until(() => asked === 2, "the watch to subscribe again");
  await until(() => events.length === 2, "a resync after it");
  expect(events.every((e) => e.type === "resync")).toBe(true);
  // A hello while subscribed asks nothing.
  (await laptop.transport.connect(studio.id)).notify("computer.hello", { name: "Laptop" });
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toBe(2);
  offWatch();
  holder.close();
});

test("a watch whose folder is gone after the other environment's restart ends: one last resync (its listing says why), and no hello asks again", async () => {
  const c = await makeLinkCluster(["studio", "laptop"], { clock: new SystemClock() });
  closers.push(() => c.close());
  const studio = c.devices.get("studio")!;
  const laptop = c.devices.get("laptop")!;
  let asked = 0;
  let offWatch = laptop.transport.handle("tree.watch", () => ({ watchId: `w${++asked}` }));
  const holder = new RemoteHolder({ transport: studio.transport, device: laptop.id, computer: () => "Laptop" });
  const events: TreeWatchEvent[] = [];
  await holder.watch("home/Laptop/proj", { as: { kind: "user", client: "app" } }, (e) => events.push(e));
  // Laptop restarts, and the folder is gone there: its holder turns the watch away for good.
  offWatch();
  offWatch = laptop.transport.handle("tree.watch", () => { asked++; throw new ContractError("not_found", "home/Laptop/proj doesn't exist"); });
  (await laptop.transport.connect(studio.id)).notify("computer.hello", { name: "Laptop" });
  await new Promise((r) => setTimeout(r, 50));
  // Subscribed then: a hello asks nothing. Drop the subscription as a restart does (the link down and up).
  expect(asked).toBe(1);
  c.net.partition(studio.key.publicKey, laptop.key.publicKey);
  await until(() => studio.transport.links().every((l) => !l.up), "the link down");
  c.net.heal(studio.key.publicKey, laptop.key.publicKey);
  for (let i = 0; i < 200; i++) {
    if (await studio.transport.connect(laptop.id).then(() => true, () => false)) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  await until(() => asked === 2 && events.length === 1, "the refused subscription and its one resync");
  for (let i = 0; i < 3; i++) (await laptop.transport.connect(studio.id)).notify("computer.hello", { name: "Laptop" });
  await new Promise((r) => setTimeout(r, 80));
  expect([asked, events.length]).toEqual([2, 1]);
  offWatch();
  holder.close();
});
