// The bot side's view of the lease (bots/main-computer.ts) over the real lease (lease/lease.ts) in memory: which
// computer runs the bots, and whether this one does, while the handshake can't be reached past the record's end.
import { describe, expect, test } from "bun:test";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemoryLeaseService, memoryLease } from "../../lease/testing";
import { LeaseMainComputer } from "../main-computer";

const names: Record<string, string> = { studio: "Studio", laptop: "Laptop" };

function pair(linkedToAll: () => boolean) {
  const clock = new FakeClock();
  const service = new MemoryLeaseService(clock);
  const studioLease = memoryLease(service, { self: "studio", clock, main: () => "studio", mayOutlast: linkedToAll });
  const laptopLease = memoryLease(service, { self: "laptop", clock, main: () => "studio", mayOutlast: () => true });
  const studio = new LeaseMainComputer({ lease: studioLease, self: "Studio", computerOf: (d) => names[d] });
  const laptop = new LeaseMainComputer({ lease: laptopLease, self: "Laptop", computerOf: (d) => names[d] });
  return { clock, service, studioLease, laptopLease, studio, laptop };
}

/** Studio holds the lease, both have read the record, then neither reaches the service until well past its end. */
async function pastTheRecordsEnd(linkedToAll: () => boolean) {
  const p = pair(linkedToAll);
  await p.studioLease.acquire();
  await p.laptopLease.refresh();
  expect(p.studio.runsHere()).toBe(true);
  expect(p.laptop.runner()).toBe("Studio");
  p.service.cutOff("studio");
  p.service.cutOff("laptop");
  const studioSaw: boolean[] = [];
  p.studio.watch(() => studioSaw.push(p.studio.runsHere()));
  const end = p.studioLease.known().expiresAt!;
  p.clock.advance(end - p.clock.now() + p.studioLease.ttlMs);
  expect(p.studioLease.state().expiresAt).toBeNull();
  return { ...p, studioSaw };
}

describe("the main environment while the handshake can't be reached", () => {
  test("past the record's end, the holder linked to every other environment runs the bots and names itself the runner", async () => {
    const p = await pastTheRecordsEnd(() => true);
    expect(p.studioLease.canAct()).toBe(true);
    expect({ runsHere: p.studio.runsHere(), runner: p.studio.runner() }).toEqual({ runsHere: true, runner: "Studio" });
    // Every change the bot side heard on the way kept the bots here.
    expect(p.studioSaw.every(Boolean)).toBe(true);
  });

  test("past the record's end, the holder whose exception says no runs no bots, and the bot side hears it", async () => {
    let linked = true;
    const p = await pastTheRecordsEnd(() => linked);
    linked = false;
    p.studioLease.recheck();
    expect(p.studioLease.canAct()).toBe(false);
    expect(p.studio.runsHere()).toBe(false);
    expect(p.studioSaw.at(-1)).toBe(false);
  });

  test("past the record's end, the other environment neither runs the bots nor names itself the runner", async () => {
    const p = await pastTheRecordsEnd(() => true);
    expect(p.laptop.runsHere()).toBe(false);
    expect(p.laptop.runner()).toBe("Studio");
  });
});
