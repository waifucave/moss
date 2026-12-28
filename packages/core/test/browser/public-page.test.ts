import { describe, expect, test } from "bun:test";
import { PublicPages } from "../../src/browser/public-page";
import { NetworkFilter, pageRequestAllowed, PUBLIC_PAGE_POLICY } from "../../src/browser/network";
import type { AppTabPort } from "../../src/browser/service";
import { FakeApp } from "./fakes";
import { FakeClock } from "../../src/contracts/fakes/clock";

const first = "https://concert.example/porto", second = "https://concert.example/lisbon";
const plugin = "moss/trigger-page";

function fixture(limitMs?: number, bot?: string, clock?: FakeClock) {
  const app = new FakeApp(), opened: string[] = [], blocked: string[][] = [];
  let battery = false, i = 0, url = "", peak = 0;
  const port: AppTabPort = {
    open: async (a) => {
      expect(a.owner).toEqual(bot ? { kind: "bot", bot } : { kind: "plugin", plugin });
      expect(a.url).toBeUndefined();
      expect(a.place).toBe("headless");
      blocked.push(a.publicPage!);
      const tab = await app.open(a);
      peak = Math.max(peak, app.tabs.size);
      return bot ? tab : { ...tab, partition: `page-${a.id}` };
    },
    command: (id, command) => app.command(id, command), list: () => app.list(), configure: (c) => app.configure(c),
  };
  const pages = new PublicPages({ app: () => port, newId: () => `read_${++i}`, battery: async () => battery, limitMs, ...(clock && { clock }) });
  let answer = async () => ({ result: { value: { url, html: "<h2>Tickets</h2><p>12 left</p>", status: 200 } } });
  app.cdpAnswer = (method, p) => {
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main" } } };
    if (method === "Page.navigate") {
      url = String(p?.url);
      opened.push(url);
      pages.report({ kind: "cdp", id: `read_${i}`, method: "Page.frameNavigated", params: { frame: { id: "main", url } } });
      return { frameId: "main" };
    }
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "Runtime.evaluate") { expect(p?.contextId).toBe(7); return answer(); }
    return {};
  };
  return {
    app, pages, opened, blocked, peak: () => peak, power: (onBattery: boolean) => { battery = onBattery; },
    read: (at: string) => pages.read(plugin, at, () => ["*.closed.example"], bot),
    wait: (fn: typeof answer) => { answer = fn; },
  };
}

describe("one-use public pages", () => {
  test("a page that settles after a pause is read once and the tab closes", async () => {
    const clock = new FakeClock(), f = fixture(20_000, "alpha", clock);
    f.wait(async () => {
      clock.stall(5 * 3_600_000);
      clock.advance(0);
      return { result: { value: { url: first, html: "ready", status: 200 } } };
    });
    expect(await f.read(first)).toMatchObject({ html: "ready" });
    expect(f.opened).toEqual([first]);
    expect(f.app.tabs.size).toBe(0);
    expect(clock.pending()).toBe(0);
  });
  test("two simultaneous reads open one after the other, with no tab left in the browser", async () => {
    const f = fixture();
    const got = await Promise.all([f.read(first), f.read(second)]);
    const shown = (url: string) => ({ url, html: "<h2>Tickets</h2><p>12 left</p>", status: 200 });
    expect(got).toEqual([shown(first), shown(second)]);
    expect(f.opened).toEqual([first, second]);
    expect(f.peak()).toBe(1);
    expect(f.app.tabs.size).toBe(0);
    expect(f.app.commands.filter((c) => c.command.kind === "close")).toHaveLength(2);
  });

  test("a signed watch opens and closes a fresh hidden tab of the bot, leaving the bot's own tab alone", async () => {
    const f = fixture(undefined, "alpha");
    const own = await f.app.open({ id: "own", owner: { kind: "bot", bot: "alpha" }, place: "headless" });
    expect(await f.read(first)).toMatchObject({ status: 200, url: first });
    expect(f.peak()).toBe(2);
    expect(await f.app.list()).toEqual([own]);
    expect(f.blocked[0]).toContain("closed.example");
  });

  test("battery power opens nothing and a missing or older browser is unavailable", async () => {
    const f = fixture();
    f.power(true);
    expect(await f.read(first)).toBe("battery");
    expect(f.peak()).toBe(0);
    f.power(false);
    await f.read(first);
    expect(f.opened).toEqual([first]);
    for (const app of [undefined, new FakeApp()]) {
      const pages = new PublicPages({ app: () => app, newId: () => "one", battery: async () => false });
      expect(await pages.read(plugin, first, () => [])).toBe("unavailable");
      expect(app?.tabs.size ?? 0).toBe(0);
      expect(app?.commands.some((c) => c.command.kind === "navigate" || c.command.kind === "cdp") ?? false).toBe(false);
    }
  });

  test("a page that never settles and a crashed page are closed", async () => {
    for (const crash of [false, true]) {
      const f = fixture(crash ? undefined : 25);
      f.wait(() => {
        if (crash) f.pages.report({ kind: "closed", id: "read_1", by: "crash" });
        return new Promise<never>(() => {});
      });
      await expect(f.read(first)).rejects.toThrow("before it could be read");
      expect(f.app.commands.at(-1)?.command.kind).toBe("close");
      expect(f.app.tabs.size).toBe(0);
    }
  });

  test("requests stay on public addresses, follow the blocked list, and leave pictures, media and fonts out", async () => {
    const f = fixture();
    await expect(f.read("https://sub.closed.example/")).rejects.toThrow("never fetches");
    expect(f.peak()).toBe(0);
    await f.read(first);
    const blocked = f.blocked[0]!;
    expect(pageRequestAllowed("https://sub.closed.example/a", "Script", blocked)).toBe(false);
    expect(pageRequestAllowed("https://concert.example/app.js", "script", blocked)).toBe(true);
    for (const type of ["Image", "font", "Media"]) expect(pageRequestAllowed(first, type, blocked)).toBe(false);
    const net = new NetworkFilter({ lookup: async (host) => host === "inside.example" ? ["10.0.0.1"] : ["203.0.113.1", "192.168.1.1"] });
    try {
      for (const host of ["inside.example", "mixed.example", "127.0.0.1", "::1"]) expect(await net.resolve(host, PUBLIC_PAGE_POLICY)).toEqual([]);
    } finally { await net.close(); }
  });
});
