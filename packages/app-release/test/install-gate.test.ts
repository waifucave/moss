import { expect, test } from "bun:test";
import { InstallGate, type InstallGateDeps } from "../src/updater";

function windowGate(overrides: Partial<InstallGateDeps> = {}) {
  const steps: string[] = [];
  const gate = new InstallGate({
    status: async () => ({ idle: true, busy: [] }),
    apply: async () => { steps.push("apply"); return "now"; },
    exiting: async () => { steps.push("exit"); return true; },
    stopApp: () => { steps.push("stop"); },
    daemonGone: async () => true,
    install: (relaunch) => { steps.push(relaunch ? "relaunch" : "install"); return true; },
    recover: () => { steps.push("recover"); },
    after: () => {}, every: () => () => {}, log: () => {},
    ...overrides,
  });
  return { gate, steps };
}

test("a poll that finishes after Quit never starts a second install or reopens the app", async () => {
  const { gate, steps } = windowGate();
  const poll = gate.downloaded("1.2.3");
  expect(await gate.quitting()).toBe(true);
  await poll;
  expect(steps).toEqual(["stop", "install"]);
});

test("a withdrawn download cannot stop the engine after a late idle answer", async () => {
  const { gate, steps } = windowGate();
  const poll = gate.downloaded("1.2.3");
  gate.gone();
  await poll;
  expect(steps).toEqual([]);
  expect(gate.stand.kind).toBe("none");
});

test("an update withdrawn during apply never asks the engine to exit", async () => {
  const { gate, steps } = windowGate({ apply: async () => { gate.gone(); return "now"; } });
  await gate.downloaded("1.2.3");
  expect(steps).toEqual([]);
});

test("a shutdown cancels a running poll and ignores a late download", async () => {
  const { gate, steps } = windowGate();
  const poll = gate.downloaded("1.2.3");
  gate.stop();
  await poll;
  await gate.downloaded("1.2.4");
  expect(steps).toEqual([]);
});

test("a slow shutdown or a failed check recovers without installing over a running engine", async () => {
  for (const daemonGone of [async () => false, async () => { throw new Error("unavailable"); }]) {
    const { gate, steps } = windowGate({ daemonGone });
    await gate.downloaded("1.2.3");
    expect(steps).toEqual(["apply", "exit", "stop", "recover"]);
  }
});
