// Runs the SessionHost conformance suite against FakeSessionHost.
import { describe, expect, test } from "bun:test";
import { runSessionHostConformance } from "../conformance/session-host";
import { FakeClock, flush } from "../fakes/clock";
import { FakeSessionDriver, FakeSessionHost } from "../fakes/session-host";

runSessionHostConformance((...args) => new FakeSessionHost(...args));

describe("FakeSessionHost: the person's Stop", () => {
  test("takes the person's waiting messages out of line, as the real host does; an interrupt that isn't theirs leaves them", async () => {
    const user = (text: string) => ({ text, device: "phone0000000000000", sentAt: 1, clientMessageId: `m-${text}` });
    for (const by of ["user", undefined] as const) {
      const host = new FakeSessionHost({ clock: new FakeClock() });
      const d = new FakeSessionDriver();
      host.open({ id: "c_one", kind: "coding", computer: "Studio" }, d);
      await host.sendUser("c_one", user("a"));
      await flush();
      expect(await host.sendUser("c_one", user("b"))).toEqual({ disposition: "queued" });
      await host.interrupt("c_one", by === undefined ? {} : { by });
      await flush();
      expect(d.turns.map((t) => (t.input as { text: string }).text)).toEqual(by === "user" ? ["a"] : ["a", "b"]);
    }
  });
});
