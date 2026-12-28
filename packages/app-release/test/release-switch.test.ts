import { expect, test } from "bun:test";
import { createRelease, ReleaseCatchUp, type ReleaseNotice } from "../src/release";

test("the other app's pending switch is a notice only until the new engine actually answers", async () => {
  let installs = 0;
  const r = createRelease({
    updater: () => ({ checkNow: async () => ({ kind: "ready", version: "2.0.0" }), install: () => { installs++; return true; } }),
    bring: async () => ({ state: "waiting" }), changed: () => {}, log: () => {},
  });
  r.event("1.0.0", { state: "waiting", incoming: "2.0.0", waitingFor: { turns: 2, agents: 1 } });
  r.event("1.0.0", { state: "switching", incoming: "2.0.0" });
  await Bun.sleep(0);
  expect(r.notice()).toMatchObject({ kind: "updating", needs: "2.0.0" });
  expect(r.catchUp.active).toBe(false);
  expect(installs).toBe(0);
  // The swap ran out of space. The old engine still serves this window.
  r.event("1.0.0", { state: "current" });
  expect(r.notice()).toBeUndefined();
  r.catchUp.start("2.0.0");
  await Bun.sleep(0);
  expect(installs).toBe(1);
});

test("an abandoned switch restores the initiating window's unsaved hold", async () => {
  let held = false;
  const r = createRelease({
    updater: () => undefined, bring: async () => ({ state: "waiting" }),
    changed: () => {}, log: () => {}, installFailed: () => { held = true; },
  });
  await r.bringWatch.start("2.0.0", "/bundle");
  r.bringWatch.event({ state: "switching" });
  r.bringWatch.event({ state: "current" });
  expect(held).toBe(true);
  expect(r.notice()?.kind).toBe("cannot");
});

test("a download still behind the engine cannot quit the app for another incompatible version", async () => {
  const notices: (ReleaseNotice | undefined)[] = [];
  let installs = 0;
  const c = new ReleaseCatchUp({
    check: async () => ({ kind: "ready", version: "1.1.0" }),
    install: () => { installs++; return true; }, notice: n => notices.push(n), after: () => {}, log: () => {},
  });
  c.start("2.0.0");
  await Bun.sleep(0);
  expect(installs).toBe(0);
  expect(notices.at(-1)).toEqual({ kind: "cannot", needs: "2.0.0" });
});
