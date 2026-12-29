import { expect, test } from "bun:test";
import { ContractError } from "../../src/contracts/common";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { RemoteHolder } from "../../src/tree/remote";
import type { TreeWatchEvent } from "../../src/tree/watch";

/** Hold the first resubscription while the link changes again or the panel closes. */
async function watching() {
  const net = new FakeLinkNetwork(), here = net.endpoint("desk"), there = net.endpoint("studio");
  const holder = new RemoteHolder({ transport: here, device: "studio", computer: () => "Studio" });
  const events: TreeWatchEvent[] = [], ended: string[] = [];
  const started = Promise.withResolvers<void>(), second = Promise.withResolvers<{ watchId: string }>();
  let calls = 0;
  there.handle("tree.watch", () => {
    if (++calls === 2) { started.resolve(); return second.promise; }
    return { watchId: `w_${calls}` };
  });
  there.handle("tree.unwatch", (p) => { ended.push((p as { watchId: string }).watchId); return {}; });
  const stop = await holder.watch("home/Studio/project", { as: { kind: "core" } }, (e) => events.push(e));
  const reconnect = () => { net.partition("studio"); net.heal("studio"); };
  reconnect();
  await started.promise;
  return { net, here, there, holder, events, ended, calls: () => calls, second, reconnect, stop };
}

test("a second reconnect during a watch request still brings back file changes", async () => {
  const w = await watching();
  w.reconnect();
  w.second.resolve({ watchId: "w_2" });
  await Bun.sleep(0); // settle the dropped request and the new subscription
  expect(w.calls()).toBe(3);
  const paths = ["home/Studio/project/notes.txt"];
  (await w.there.connect("desk")).notify("tree.changed", { watchId: "w_3", paths });
  await Bun.sleep(0);
  expect(w.events).toContainEqual({ type: "resync" });
  expect(w.events.at(-1)).toEqual({ type: "changed", paths });
  w.stop();
  w.holder.close();
});

test("the environment starting up says hello before the first watch refusal arrives", async () => {
  const w = await watching();
  (await w.there.connect("desk")).notify("computer.hello", {});
  await Bun.sleep(0);
  w.second.reject(new ContractError("busy", "still starting"));
  await Bun.sleep(0);
  expect(w.calls()).toBe(3);
  w.stop();
  w.holder.close();
});

test("closing the panel while it resubscribes releases the new watch too", async () => {
  const w = await watching();
  w.stop();
  w.second.resolve({ watchId: "w_2" });
  await Bun.sleep(0);
  expect(w.ended).toEqual(["w_2"]);
  expect(w.events).toEqual([]);
  w.holder.close();
});
