import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";

const homes: string[] = [];
const home = () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-session-recovery-"));
  homes.push(dir);
  return dir;
};
afterEach(async () => {
  await flush();
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const code = { id: "c_work", kind: "coding" as const, computer: "Studio" };
const user = (text: string) => ({ text, clientMessageId: `m-${text}`, sentAt: 1, device: "desk" });

for (const first of ["person", "delivery"] as const) {
  test(`retry from a ${first} after Stop and restart answers the original send without resuming`, async () => {
    const options = { home: home(), clock: new FakeClock(), computer: code.computer };
    const host = new DurableSessionHost(options);
    const driver = new FakeSessionDriver({ canFold: false });
    host.open(code, driver);
    const delivery = { from: "session" as const, session: "c_lead", text: "check it", deliveryId: "check-once" };
    const sent = await host.sendUser(code.id, user("go"));
    const queued = await host.deliver(code.id, delivery);
    driver.end();
    await flush();
    driver.end();
    await flush();
    await host.stop(code.id);
    const count = host.length(code.id);
    await host.close();

    const next = new DurableSessionHost(options);
    const resumed = new FakeSessionDriver();
    let starts = 0;
    next.setResumer(async ({ id }) => { starts++; next.reopenStopped(id, resumed); return true; });
    if (first === "person") expect(await next.sendUser(code.id, user("go"))).toEqual(sent);
    else expect(await next.deliver(code.id, delivery)).toEqual(queued);
    expect(starts).toBe(0);
    expect(next.length(code.id)).toBe(count);
    expect(next.get(code.id)?.status).toBe("stopped");
    await next.sendUser(code.id, user("new"));
    expect(await next.deliver(code.id, delivery)).toEqual(queued);
    expect(await next.sendUser(code.id, user("go"))).toEqual(sent);
    expect(starts).toBe(1);
    expect(resumed.turns.map((t) => t.input)).toMatchObject([{ text: "new" }]);
    expect(next.waiting(code.id)).toBe(0);
    await next.close();
  });
}
