// Relay settings stay outside the three-step guide.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import { pageCall, PAGE_CALLS, type PageClient, type PageDeps } from "../src/main/core-pages";

GlobalRegistrator.register();
const { showWelcome } = await import("../src/core/pages");
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("the guide's relay page", () => {
  test("the guide leaves the relay in Devices", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const calls: string[] = [];
    await showWelcome(host, key => key, async name => {
      calls.push(name);
      return { providers: [] };
    }, () => {});
    expect(host.querySelector("[data-moss-welcome=relay]")).toBeNull();
    expect(calls.some(name => /relay/i.test(name))).toBe(false);
    host.remove();
  });

  test("the page's calls reach the engine's relay methods, and only with a known mode", async () => {
    expect(PAGE_CALLS).toContain("welcome.relay");
    expect(PAGE_CALLS).toContain("welcome.setRelay");
    const seen: [string, unknown][] = [];
    const client = { request: async (m: string, p: unknown) => { seen.push([m, p]); return { mode: "n0" }; } } as unknown as PageClient;
    const deps = { client: () => client, lang: () => "en" } as unknown as PageDeps;
    await pageCall("welcome.relay", {}, deps);
    await pageCall("welcome.setRelay", { mode: "custom", url: "https://r.example.test" }, deps);
    await expect(pageCall("welcome.setRelay", { mode: "bogus" }, deps)).rejects.toThrow();
    // The relay, and the plugins installed (to list the relay ones).
    expect(seen).toEqual([["device.relay.get", {}], ["plugin.list", {}], ["device.relay.set", { mode: "custom", url: "https://r.example.test" }]]);
  });
});
