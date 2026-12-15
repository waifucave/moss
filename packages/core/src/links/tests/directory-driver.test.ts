// The directory driver's refresh: an ask made while a refresh runs is served by one more run after it, so a sign-in
// that lands after the running refresh read "not signed in" still reaches the account's scope at once.
import { describe, expect, test } from "bun:test";
import type { FileDeviceRegistry } from "../../devices/registry";
import { DirectoryDriver } from "../directory-driver";

const registry = { pairs: () => [], watch: () => () => undefined } as unknown as FileDeviceRegistry;

function gate(): { wait: Promise<void>; release(): void } {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  return { wait, release };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

function driver(refresh: () => Promise<void>): DirectoryDriver {
  return new DirectoryDriver({ registry, signedIn: async () => false, refresh, republishMs: 3_600_000 });
}

describe("DirectoryDriver.refresh", () => {
  test("a sign-in that lands while a refresh runs, after it read 'not signed in', reaches the account scope without waiting for the republish", async () => {
    let signedIn = false;
    let scope = "none";
    const gates = [gate(), gate()];
    let run = 0;
    const d = driver(async () => {
      scope = signedIn ? "account" : "group";
      await gates[run++]!.wait;
    });
    const first = d.refresh();
    await tick();
    expect(scope).toBe("group");
    signedIn = true;
    const second = d.refresh();
    gates[0]!.release();
    await tick();
    gates[1]!.release();
    await Promise.all([first, second]);
    expect(scope).toBe("account");
    d.close();
  });

  test("several asks during one run mean one more run, not one per ask", async () => {
    let runs = 0;
    const g = gate();
    const d = driver(async () => {
      runs++;
      if (runs === 1) await g.wait;
    });
    const first = d.refresh();
    await tick();
    const asks = [d.refresh(), d.refresh(), d.refresh()];
    g.release();
    await Promise.all([first, ...asks]);
    expect(runs).toBe(2);
    d.close();
  });

  test("an ask with no run in flight runs once", async () => {
    let runs = 0;
    const d = driver(async () => void runs++);
    await d.refresh();
    await tick();
    expect(runs).toBe(1);
    await d.refresh();
    expect(runs).toBe(2);
    d.close();
  });

  test("no run starts after close()", async () => {
    let runs = 0;
    const g = gate();
    const d = driver(async () => {
      runs++;
      await g.wait;
    });
    const first = d.refresh();
    await tick();
    const second = d.refresh();
    d.close();
    g.release();
    await Promise.all([first, second]);
    await tick();
    expect(runs).toBe(1);
  });
});
