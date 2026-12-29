// A block of the drive that reads back as zeros takes several records of a conversation at once (event-log.ts, `heldElsewhere`): with one environment
// those alone are lost, and with two the records come back from the other one, whichever of them was damaged. Lane D's real host on each, lane H's sync
// between them.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SystemClock } from "../../clock/system-clock";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import type { SessionRecord } from "../../contracts/session-host";
import { hostForSync } from "../../daemon-session-sync";
import { makeLinkCluster } from "../../links/testing";
import { DurableSessionHost } from "../../sessions/durable-host";
import { LOST_EVENT_TYPE } from "../../sessions/event-log";
import { sessionLogPath } from "../../sessions/ids";
import { projectRecords } from "../../sessions/wire";
import { SessionRecordSync } from "../session-records";

let stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.reverse()) await s();
  stops = [];
});

async function waitFor(what: string, cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

const ID = "b_alpha";
const TURNS = 12;
const clock = new FakeClock();
const home = () => {
  const h = mkdtempSync(join(tmpdir(), "moss-damaged-log-"));
  stops.push(() => rmSync(h, { recursive: true, force: true }));
  return h;
};
const open = (h: string, name: string, others: () => readonly string[]) => {
  const host = new DurableSessionHost({ home: h, clock, computer: name, runsHere: () => name === "Studio", mayStart: () => name === "Studio", others });
  const driver = new FakeSessionDriver({ canFold: true });
  host.open({ id: ID, kind: "bot", bot: "alpha", computer: "Studio" }, driver);
  return { host, driver };
};
/** What the person wrote and what the bot said, in order. */
const said = (host: DurableSessionHost) => projectRecords(host.history(ID), { kind: "bot" }).filter((e) => e.type === "user_message" || e.type === "assistant_message").map((e) => String(e.text));
/** Records as their environment wrote them, a copy's marks left out. */
const bare = (host: DurableSessionHost) => host.history(ID).map((r) => { const { copiedFrom: _c, late: _l, ...rest } = r as SessionRecord & { copiedFrom?: string; late?: boolean }; return rest; });
const lost = (host: DurableSessionHost) => host.history(ID).filter((r) => r.type === "driver" && r.event.type === LOST_EVENT_TYPE).length;
const asked = (n: number) => `asked ${n}`;
async function turns(at: { host: DurableSessionHost; driver: FakeSessionDriver }) {
  for (let n = 0; n < TURNS; n++) {
    await at.host.sendUser(ID, { text: asked(n), device: "d", sentAt: n + 1, clientMessageId: `m-${n}` });
    await flush();
    at.driver.emit({ type: "assistant_message", text: `answered ${n}` });
    at.driver.end({ text: `answered ${n}` });
    await flush();
  }
}
/** Zeros over a stretch of the log, from the middle of the turn that asked `from` to the middle of the one that asked `to`. */
function damage(h: string, from: number, to: number): string {
  const path = sessionLogPath(h, "alpha", ID), whole = readFileSync(path);
  whole.fill(0, whole.indexOf(asked(from)), whole.indexOf(asked(to)));
  writeFileSync(path, whole);
  return path;
}

describe("a conversation with a damaged stretch", () => {
  test("one environment: the stretch alone is lost, and everything after it stays", async () => {
    const h = home(), first = open(h, "Studio", () => []);
    await turns(first);
    const before = first.host.history(ID);
    damage(h, 3, 5);
    const { host } = open(h, "Studio", () => []);
    const after = host.history(ID).slice(0, before.length);
    expect(lost(host)).toBeGreaterThan(3);
    for (const [i, r] of after.entries()) if (!(r.type === "driver" && r.event.type === LOST_EVENT_TYPE)) expect(r).toEqual(before[i]!);
    expect(said(host)).toContain("answered 11");
    expect(said(host)).toContain("asked 0");
  });

  test("a copy whose environment is no longer paired keeps what is left of it: nothing would bring the rest", async () => {
    const h = home(), first = open(h, "Studio", () => []);
    await turns(first);
    damage(h, 3, 5);
    const { host } = open(h, "Laptop", () => ["Mini"]);
    expect(lost(host)).toBeGreaterThan(3);
    expect(said(host)).toContain("answered 11");
  });

  for (const damaged of ["Laptop", "Studio"] as const) test(`two environments, the ${damaged === "Laptop" ? "copy" : "one running the bot"} damaged: every record comes back from the other, and both hold the same log`, async () => {
    const c = await makeLinkCluster(["Studio", "Laptop"], { clock: new SystemClock() });
    stops.push(() => c.close());
    const homes = { Studio: home(), Laptop: home() };
    const start = (name: "Studio" | "Laptop") => {
      const dev = c.devices.get(name)!;
      const at = open(homes[name], name, () => [name === "Studio" ? "Laptop" : "Studio"]);
      const sync = new SessionRecordSync({ self: dev.id, computer: () => name, transport: dev.transport, registry: dev.registry, host: hostForSync(at.host), lateRetryMs: 50 });
      stops.push(() => sync.close());
      return { ...at, sync };
    };
    const at = { Studio: start("Studio"), Laptop: start("Laptop") };
    await c.devices.get("Laptop")!.transport.connect(c.devices.get("Studio")!.id);
    await turns(at.Studio);
    await waitFor("the copy", () => at.Laptop.host.head(ID) === at.Studio.host.head(ID));
    await Promise.all([at.Studio, at.Laptop].map((x) => x.host.settled(ID)));
    const all = said(at.Studio.host);
    expect(all).toHaveLength(2 * TURNS);

    // The damaged one's engine stops, and starts again.
    const [one, other] = [c.devices.get("Studio")!, c.devices.get("Laptop")!];
    c.net.partition(one.key.publicKey, other.key.publicKey);
    await waitFor("the link down", () => ![...one.transport.links(), ...other.transport.links()].some((l) => l.up));
    at[damaged].sync.close();
    const path = damage(homes[damaged], 3, 5);
    at[damaged] = start(damaged);
    c.net.heal(one.key.publicKey, other.key.publicKey);
    while (!one.transport.links().some((l) => l.up)) await other.transport.connect(one.id).catch(() => Bun.sleep(50));
    const [studio, laptop] = [at.Studio.host, at.Laptop.host];
    await waitFor("everything said, on both", () => [studio, laptop].every((h) => all.every((t) => said(h).includes(t))));
    await waitFor("one log on both", () => studio.head(ID) === laptop.head(ID));
    await Promise.all([studio, laptop].map((h) => h.settled(ID)));
    for (const h of [studio, laptop]) {
      expect(lost(h)).toBe(0);
      expect([...said(h)].sort()).toEqual([...all].sort());
    }
    expect(bare(laptop)).toEqual(bare(studio));
    // A copy's come back in their places; those of the one running the bot stand at the end, as any that another environment held do.
    if (damaged === "Laptop") expect(said(laptop)).toEqual(all);
    expect(readdirSync(dirname(path)).filter((f) => f.includes(".corrupt-"))).toHaveLength(1);
  }, 30_000);
});
