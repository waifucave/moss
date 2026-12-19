// The computer's one plain line (control needs Accessibility there) on the app's way to watch another computer: B writes it on its control
// stream when input arrives and it can't act on it, and A's relay hands it to the app's view as an event frame, beside the cursor's. Two engines
// on the in-memory link network, B's helper a fake that reports Accessibility off.
import { afterEach, describe, expect, test } from "bun:test";
import { SCREEN_FRAME_INPUT } from "@waifucave/moss-protocol";
import { FakeLinkNetwork } from "../../src/contracts/fakes/link-transport";
import { peerCall } from "../../src/links/peer-call";
import { mountScreen } from "../../src/screen";
import { ACCESSIBILITY_OFF } from "../../src/screen/permissions";
import { encodeJsonFrame, ScreenRemote } from "../../src/screen/remote";
import { AppDuplex, flush, until } from "./fakes";
import { grantingHelper } from "./permissions-fake";

let stops: (() => void)[] = [];
afterEach(() => {
  for (const s of stops.splice(0).reverse()) s();
});

function setup(accessibility: boolean) {
  const net = new FakeLinkNetwork();
  const aT = net.endpoint("A");
  const bT = net.endpoint("B");
  const g = grantingHelper({ grants: { screenRecording: true, accessibility } });
  const b = mountScreen({
    transport: bT, helper: { spawn: g.spawn }, tuning: { idleMs: 25 },
    helperTimeouts: { readyMs: 300, displaysMs: 300, startMs: 300, stopMs: 300, permissionsMs: 300 },
    newId: (() => { let n = 0; return () => `sc_${++n}`; })(),
  });
  bT.handle("peer.call", (params, from) => peerCall({
    computer: () => "Studio", devices: {} as never, ledger: {} as never, render: {} as never, clock: { now: () => 1_000 },
    dispatch: async (method, p, caller) => {
      const h = b.handlers[method];
      if (h === undefined) throw new Error(`no ${method}`);
      return h(p, { caller });
    },
  }, params, from));
  const a = new ScreenRemote({ transport: aT, deviceOf: (name) => (name === "Studio" ? "B" : undefined), streamWaitMs: 300, newId: () => "sr_1" });
  stops.push(() => { a.close(); b.close(); });
  return { a, g };
}

describe("the relay passes the environment's one plain line to the app's view", () => {
  test("input on an environment with no Accessibility comes back to the view as one notice event, and no input reaches its helper", async () => {
    const s = setup(false);
    const answer = await s.a.watch(1, { computer: "Studio", display: 1 });
    const app = new AppDuplex();
    s.a.attach(answer.session, app);
    await flush();
    app.up(encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 10, y: 10 }), encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "text", text: "hi" }));
    await until(() => app.events().some((e) => e.ev === "notice"), 1500);
    expect(app.events().filter((e) => e.ev === "notice")).toEqual([{ ev: "notice", text: ACCESSIBILITY_OFF }]);
    expect(s.g.helper.ops("input")).toEqual([]);
  });

  test("with Accessibility on there is no line, and the input goes through", async () => {
    const s = setup(true);
    const answer = await s.a.watch(1, { computer: "Studio", display: 1 });
    const app = new AppDuplex();
    s.a.attach(answer.session, app);
    await flush();
    app.up(encodeJsonFrame(SCREEN_FRAME_INPUT, { kind: "move", x: 10, y: 10 }));
    await until(() => s.g.helper.ops("input").length === 1, 1500);
    expect(app.events().filter((e) => e.ev === "notice")).toEqual([]);
  });

  test("a line of another kind is still left out, and a notice that is not text is too", async () => {
    const s = setup(false);
    const answer = await s.a.watch(1, { computer: "Studio", display: 1 });
    const app = new AppDuplex();
    s.a.attach(answer.session, app);
    await flush();
    s.g.helper.event({ ev: "cursor", x: 1, y: 2, shapeId: "arrow" });
    await flush();
    await flush();
    expect(app.events()).toEqual([{ ev: "cursor", x: 1, y: 2, shapeId: "arrow" }]);
  });
});
