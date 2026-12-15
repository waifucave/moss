// Linux parity row, live: the bots' headless browser where Ubuntu restricts unprivileged user namespaces and MOSS's
// AppArmor profile isn't installed (an AppImage, or no package at all). MOSS_HEADLESS_TESTS=1 (the pinned shell is
// installed into MOSS_HEADLESS_DIR or a temp folder), on a runner with the restriction on and no profile of MOSS's.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NetworkFilter, policyFor } from "../../../src/browser/network";
import type { AppTabEvent, TabOwner } from "../../../src/browser/contract";
import { HeadlessBrowser } from "../../../src/browser/headless";

const linux = process.platform === "linux";
const RUN = linux && process.env.MOSS_HEADLESS_TESTS === "1";
const lab: TabOwner = { kind: "bot", bot: "lab" };

describe.skipIf(!RUN)("linux parity: the bots' headless browser, for real", () => {
  let dir = "";
  const events: AppTabEvent[] = [];
  const logs: string[] = [];
  let server: ReturnType<typeof Bun.serve>;
  let network: NetworkFilter;
  let browser: HeadlessBrowser;

  // Built in beforeAll, never at load: a skipped describe still runs its body.
  beforeAll(() => {
    dir = process.env.MOSS_HEADLESS_DIR ?? mkdtempSync(join(tmpdir(), "moss-parity-headless-"));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("<title>ParityFixture</title><p>ok</p>", { headers: { "content-type": "text/html" } }) });
    network = new NetworkFilter({ lookup: async () => ["127.0.0.1"] });
    browser = new HeadlessBrowser({
      dir, computer: "Server", network, report: (e) => events.push(...e), streamData: () => undefined,
      policyFor: (owner) => (owner.kind === "bot" && owner.bot === "lab" ? { loopback: true, privateNetworks: false, linkLocal: false } : policyFor(owner)),
      log: (l) => logs.push(l), newId: () => "t1", idleMs: 2_000,
    });
  });
  afterAll(async () => { await browser?.shutdown(); await network?.close(); server?.stop(true); });

  test("the bots' headless browser starts on Ubuntu 24.04 with the user-namespace restriction on and no MOSS AppArmor profile", async () => {
    const restricted = readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1";
    const profile = ["moss-app", "moss-code"].some((n) => existsSync(join("/etc/apparmor.d", n)));
    let title = "";
    let error = "";
    try {
      await browser.open({ id: "t1", owner: lab, url: `http://127.0.0.1:${server.port}/`, place: "headless" });
      const until = Date.now() + 30_000;
      while (title === "" && Date.now() < until) {
        for (const e of events) if (e.kind === "changed" && e.tab.id === "t1" && e.tab.title === "ParityFixture" && !e.tab.loading) title = e.tab.title;
        if (title === "") await Bun.sleep(100);
      }
    } catch (e) { error = e instanceof Error ? e.message.slice(0, 160) : String(e); }
    console.log(`PARITY headless-ubuntu-userns: restrictionOn=${restricted} mossProfileInstalled=${profile} title=${JSON.stringify(title)} error=${JSON.stringify(error)} log=${JSON.stringify(logs.filter((l) => /sandbox/i.test(l)).slice(-1))}`);
    expect(restricted).toBe(true);
    expect(profile).toBe(false);
    expect(error).toBe("");
    expect(title).toBe("ParityFixture");
  }, 180_000);
});
