// The trigger of a routine that runs before an appointment (moss/mac-calendar), as built, in the real plugin host: it is offered once the part is on, hears by the
// part's own tool that something changed, reads and fires. The part's tools are stand-ins and the appointments made up: MOSS Connect isn't started, no calendar is read.
import { afterAll, expect } from "bun:test";
import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { buildDevBundledPlugins, devBundledSource, stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { startPluginHost } from "../daemon-host";

const PLUGINS = join(import.meta.dir, "../../../../../plugins/moss"), temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

darwinTest("an appointment that is added starts the routine that waits for it", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-calendar-home-"))), sources = realpathSync(mkdtempSync(join(tmpdir(), "moss-calendar-")));
  temps.push(home, sources);
  cpSync(join(PLUGINS, "moss.json"), join(sources, "moss", "moss.json"), { recursive: true });
  for (const id of ["mac-calendar", "mac-connect"]) cpSync(join(PLUGINS, "plugins", id), join(sources, "moss", "plugins", id), { recursive: true, filter: (from) => !/node_modules|\/test$|\/helper$|moss\.build\.json$/.test(from) });
  symlinkSync(realpathSync(join(PLUGINS, "plugins/mac-connect/node_modules")), join(sources, "node_modules"), "junction");
  await buildDevBundledPlugins({ sources, ids: ["moss"], mossHome: home });
  const staged = stageBundledPlugins({ ...devBundledSource(home)!, out: stagedBundledDir(home) }), secrets = new MemorySecretStore();
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [staged.dir!], settleMs: 50 });
  const fired: unknown[][] = [], events: Record<string, unknown>[] = [], asked: string[] = [];
  let at = 0, news: (() => void) | undefined;
  const ph = await startPluginHost({
    home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests, log: () => undefined,
    handlers: [{
      "tools.read": async (ctx, args) => {
        const [server, tool, input] = args as [string, string, { since?: string }];
        asked.push(`${ctx.pluginId} ${server} ${tool}`);
        if (tool === "find_events") return { ok: true, text: JSON.stringify({ events, more: 0 }) };
        if (input.since === `s:${at}`) await new Promise<void>((r) => { news = r; });
        return { ok: true, text: JSON.stringify({ at: `s:${at}`, changed: true }) };
      },
      "routines.fire": async (_ctx, args) => { fired.push([...args]); return null; },
    }],
  });
  const until = async (what: string, yes: () => boolean): Promise<void> => { for (let i = 0; i < 600; i++) { if (yes()) return; await Bun.sleep(25); } throw new Error(`timed out: ${what}`); };
  try {
    expect(ph.triggers.offered()).toEqual([]);
    await opened.registry.setEnabled("moss/mac-calendar", true);
    expect(ph.triggers.offered().map((t) => t.type)).toEqual(["calendar"]);
    expect(await ph.triggers.check("calendar", { before: "1h" })).toMatchObject({ summary: "1 hour before each appointment in Calendar", fields: { before: "1h" } });
    // Nothing is waited for before a routine does.
    expect(asked).toEqual(["moss/mac-calendar calendar find_events"]);
    await ph.triggers.arm("calendar", "r_1", { before: "1h" });
    await until("it waits for a change", () => news !== undefined);
    // (Its moment is a second from now: later than the routine, as it has to be.)
    events.push({ id: "E1", title: "Review", start: new Date(Date.now() + 3_600_000 + 1_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString(), allDay: false, calendar: "Work" });
    at++;
    news!();
    await until("the routine to start", () => fired.length === 1);
    expect(fired[0]!.slice(0, 2)).toEqual(["r_1", "calendar"]);
    expect(String(fired[0]![2])).toStartWith("An appointment in Calendar.\n\nReview\n");
  } finally {
    news?.();
    await ph.close();
    opened.close();
  }
}, 60_000);
