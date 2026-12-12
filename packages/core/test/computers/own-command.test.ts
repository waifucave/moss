// `ownEngineCommand`: the home copy's path, only while the running engine is that copy.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownEngineCommand } from "../../src/computers/own-command";
import { engineBinaryPath } from "../../src/update/engine-copy";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeComputerRegistry } from "../../src/contracts/fakes/computer-registry";
import { computersApiRoutes } from "../../src/computers/api";
import { areasApi, type AreaServices } from "../../src/plugin-host/api/areas";
import { createApiRouter } from "../../src/plugin-host/api/router";

const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-own-command-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("ownEngineCommand", () => {
  test("the home copy when the running engine is it; absent for anything else", () => {
    const copy = engineBinaryPath(home);
    mkdirSync(join(copy, ".."), { recursive: true });
    writeFileSync(copy, "x");
    const elsewhere = join(home, "other-moss-core");
    writeFileSync(elsewhere, "x");
    expect(ownEngineCommand(home, copy)).toBe(copy);
    // The same file reached through a link is still the copy.
    const link = join(home, "link-to-copy");
    symlinkSync(copy, link);
    expect(ownEngineCommand(home, link)).toBe(copy);
    // From source (a plain Bun), an engine started from anywhere else, no home, no copy installed.
    expect(ownEngineCommand(home, "/usr/local/bin/bun")).toBeUndefined();
    expect(ownEngineCommand(home, elsewhere)).toBeUndefined();
    expect(ownEngineCommand(undefined, copy)).toBeUndefined();
    expect(ownEngineCommand(join(home, "empty"), copy)).toBeUndefined();
  });
});


// B's registry: self is B, with a peer row A. The command callback is present, and still only B's own row carries it.

const PLUGIN = { pluginId: "delegation", caller: { kind: "plugin" as const, pluginId: "delegation" } };
const registryOfB = () => new FakeComputerRegistry({ clock: new FakeClock(), self: { name: "Laptop1", device: "dev-b" }, others: [{ name: "Studio", device: "dev-a" }] });

describe("command on B's own row only", () => {
  test("B's list and get: B carries its command, A's row (a peer) has none, in the same row", async () => {
    const api = computersApiRoutes(registryOfB(), undefined, () => "/h/b/.moss/bin/daemon/moss-core");
    const list = (await api["computers.list"]!([], PLUGIN)) as { name: string; command?: string }[];
    expect(list.map((c) => [c.name, c.command])).toEqual([["Laptop1", "/h/b/.moss/bin/daemon/moss-core"], ["Studio", undefined]]);
    expect(((await api["computers.get"]!(["Laptop1"], PLUGIN)) as { command?: string }).command).toBe("/h/b/.moss/bin/daemon/moss-core");
    expect("command" in ((await api["computers.get"]!(["Studio"], PLUGIN)) as object)).toBe(false);
  });

  test("the real wiring: s.home and the running engine being the home copy put command on the own row; the watch path too", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-own-wiring-")));
    try {
      const copy = engineBinaryPath(home);
      mkdirSync(join(copy, ".."), { recursive: true });
      symlinkSync(process.execPath, copy); // the running engine IS the home copy (same real file)
      const registry = registryOfB();
      const services = { bots: () => undefined, links: () => undefined, node: () => ({ registry, holds: undefined }) as never, home } as AreaServices;
      const router = createApiRouter({ registry: { get: (id: string) => (id === "delegation" ? ({ id, enabled: true, state: "running", granted: ["computers.read"], capabilities: ["computers.read"] } as never) : undefined) }, handlers: [areasApi(services)] });
      const call = (path: string, args: unknown[]) => router({ pluginId: "delegation", process: "shared", path, args, caller: PLUGIN.caller });
      const list = (await call("computers.list", [])) as { name: string; command?: string }[];
      expect(list.find((c) => c.name === "Laptop1")?.command).toBe(copy);
      expect(list.find((c) => c.name === "Studio")?.command).toBeUndefined();
      // The watch: the own row's delivery carries command, a peer row's does not.
      const heard: { name: string; command?: string }[] = [];
      await call("computers.watch", [(c: { name: string; command?: string }) => heard.push(c)]);
      registry.setOnline("Laptop1", true);
      registry.setOnline("Studio", false);
      expect(heard.map((c) => [c.name, c.command])).toEqual([["Laptop1", copy], ["Studio", undefined]]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
