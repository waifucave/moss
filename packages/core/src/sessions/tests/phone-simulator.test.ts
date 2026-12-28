// An in-memory picture stream. No device, simulator or preview executable is needed here.
import { expect, test } from "bun:test";
import type { MossConn } from "../../ipc/moss";
import { StreamHub } from "../../streams/hub";
import { phoneSimulatorMethods } from "../phone-simulator";

const phone = (n: number) => ({ connId: n, role: "remote", caller: { kind: "user", client: "ios", device: "phone" + n }, follows: new Map() }) as unknown as MossConn;

test("simulator pictures belong to the watching connection and stop when it leaves", async () => {
  const hub = new StreamHub();
  const host = { pluginId: "preview", side: "own" as const };
  const udid = "01234567-89ab-cdef-0123-456789abcdef";
  const first = phone(1), other = phone(2), closed: string[] = [];
  let stream = "";
  const methods = phoneSimulatorMethods((id) => id !== "code" ? undefined : {
    hub, pluginId: host.pluginId,
    status: async () => ({ tool: { kind: "ready" }, devices: [
      { name: "Phone", udid, runtime: "iOS", state: "Booted" },
      { name: "Tablet", udid: "00000000-0000-0000-0000-000000000001", runtime: "iOS", state: "Shutdown" },
    ] }),
    open: async (owner, selected) => {
      expect(selected).toBe(udid);
      hub.open(host, "frames/" + owner, { udid }, (event) => { if (event.type === "open") stream = event.id; });
      return { kind: "streaming", udid };
    },
    input: async (owner, input) => {
      expect(owner).toBe(watch);
      expect(input).toMatchObject({ kind: "tap", x: 200, y: 300 });
      return { ok: true };
    },
    close: async (owner) => { closed.push(owner); },
  });
  const call = (c: MossConn, name: string, p: object) => Promise.resolve(methods["session." + name]!(c, p));
  expect(await call(first, "simulators", { id: "away" })).toEqual({ devices: [] });
  expect(await call(first, "simulators", { id: "code" })).toEqual({ devices: [{ name: "Phone", udid, runtime: "iOS" }] });
  await expect(call(first, "watchSimulator", { id: "away", udid })).rejects.toThrow("available");
  const { watch } = await call(first, "watchSimulator", { id: "code", udid }) as { watch: string };
  await expect(call(other, "simulatorFrames", { watch })).rejects.toThrow("available");
  await expect(call(other, "stopSimulator", { watch })).rejects.toThrow("available");
  await hub.write(stream, host, new Uint8Array([0, 0, 0, 2, 1, 7]));
  expect(await call(first, "simulatorFrames", { watch })).toEqual({ data: "AAAAAgEH" });
  const touch = { watch, input: { kind: "tap", frameWidth: 400, frameHeight: 1200, x: 0.5, y: 0.25 } };
  expect(await call(first, "simulatorInput", touch)).toEqual({ ok: true });
  await expect(call(other, "simulatorInput", touch)).rejects.toThrow("available");
  const reading = call(first, "simulatorFrames", { watch });
  first.follows.forEach((f) => f());
  expect(await reading).toEqual({ ended: true });
  expect(closed).toEqual([watch]);
});
