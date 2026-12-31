// The trigger of a routine that runs before an appointment (moss/mac-calendar), as built and whole: the real plugin host, the core's own `tools.read`, the part's own
// server as a process, and at the end of the line a stand-in for MOSS Connect on a socket of the test's. The appointments are made up: MOSS Connect isn't started, and
// no calendar is read.
import { afterAll, expect } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConnectorPermissionTable } from "../../agent/mcp/connector-permissions";
import { toolSettingFor } from "../../approvals/tool-permissions";
import { StdioMcpLauncher } from "../../computers/stdio-mcp";
import { FakeApprovalBroker } from "../../contracts/fakes/approval-broker";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { buildDevBundledPlugins, devBundledSource, stageBundledPlugins, stagedBundledDir } from "../../registry/bundled-stage";
import { openPluginRegistry } from "../../registry/open";
import { PluginMcp } from "../../runtime-sdk/turn-loop/plugin-mcp";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { startPluginHost } from "../daemon-host";
import { ownToolsApi } from "../own-tools";
import { writeParentPlugin } from "../../../test/helpers/parent-plugin";

const CONNECT = join(import.meta.dir, "../../../../../plugins/moss/plugins/mac-connect"), PLUGINS = join(CONNECT, "../.."), temps: string[] = [];
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

darwinTest("an appointment that is added starts the routine that waits for it; without macOS's yes the refusal says where to give it", async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-calendar-home-"))), sources = realpathSync(mkdtempSync(join(tmpdir(), "moss-calendar-"))), short = realpathSync(mkdtempSync("/tmp/mc-"));
  temps.push(home, sources, short);
  writeParentPlugin(join(sources, "moss"));
  const parts = (JSON.parse(readFileSync(join(CONNECT, "moss.json"), "utf8")) as { helper: { clients: string[] } }).helper.clients;
  for (const id of [...parts.map((p) => p.slice("moss/".length)), "mac-connect"]) cpSync(join(PLUGINS, "plugins", id), join(sources, "moss", "plugins", id), { recursive: true, filter: (from) => !/node_modules|\/test$|\/helper$|moss\.build\.json$/.test(from) });
  symlinkSync(realpathSync(join(CONNECT, "node_modules")), join(sources, "node_modules"), "junction");
  // (Its app's folder alone: the part's server isn't offered without one.)
  const app = join(sources, "moss", "plugins", "mac-connect", "helper", "MOSS Connect.app", "Contents");
  mkdirSync(join(app, "MacOS"), { recursive: true });
  writeFileSync(join(app, "Info.plist"), "<plist/>");
  await buildDevBundledPlugins({ sources, ids: ["moss"], mossHome: home });

  // MOSS Connect: one line in, one line out.
  const events: Record<string, unknown>[] = [], asked: string[] = [];
  let at = 0, allowed = false, news: (() => void) | undefined;
  const connect = createServer((c) => {
    c.on("error", () => {});
    c.on("data", (d) => {
      const q = JSON.parse(String(d)) as { op: string; call: string; args: { since?: string } }, say = (a: unknown): void => { c.end(`${JSON.stringify(a)}\n`); };
      asked.push(`${q.op} ${q.call}`);
      if (!allowed) return say({ ok: false, why: "not-allowed", error: "macOS doesn't let MOSS Connect do this yet. The person allows it by connecting this app in MOSS, or in System Settings › Privacy & Security › Calendars." });
      if (q.call === "calendar.events") return say({ ok: true, result: { events, more: 0 } });
      const now = (): void => say({ ok: true, result: { at: `s:${at}`, changed: q.args.since !== `s:${at}` } });
      if (q.args.since === `s:${at}`) news = now; else now();
    });
  });
  const socket = join(short, "h.sock");
  await new Promise<void>((done) => connect.listen(socket, done));

  const staged = stageBundledPlugins({ ...devBundledSource(home)!, out: stagedBundledDir(home) }), secrets = new MemorySecretStore();
  const opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets, bundledDirs: [staged.dir!], settleMs: 50 });
  const fired: unknown[][] = [];
  let mcp: PluginMcp | undefined, table: ConnectorPermissionTable = {};
  const stdio = new StdioMcpLauncher({ prepare: async () => ({ config: { command: process.execPath, args: [join(PLUGINS, "plugins/mac-calendar/server.ts")], env: { CONNECT_SOCKET: socket } }, cwd: short, release: () => {} }) });
  const ph = await startPluginHost({
    home, computer: "Studio", registry: opened.registry, secrets, bundledDigests: staged.digests, log: () => undefined,
    handlers: [{ "routines.fire": async (_ctx, args) => { fired.push([...args]); return null; } }, ownToolsApi(() => mcp && {
      listing: () => mcp!.toolListing(), call: mcp.call, waits: () => undefined, nameOf: () => "Calendar",
      setting: (tool) => toolSettingFor({ table: () => table, readOnly: () => undefined }, mcp!.toolListing(), tool),
    })],
  });
  const until = async (what: string, yes: () => boolean): Promise<void> => { for (let i = 0; i < 800; i++) { if (yes()) return; await Bun.sleep(25); } throw new Error(`timed out: ${what}`); };
  try {
    expect(ph.triggers.offered()).toEqual([]);
    // Each of the person's apps, once connected, has its server: nothing of its manifest is refused.
    for (const p of parts) await opened.registry.setEnabled(p, true);
    expect(opened.registry.entries("mcpServers").filter((e) => e.state === "active").map((e) => e.pluginId).sort()).toEqual([...parts].sort());
    expect(parts.flatMap((p) => (opened.registry.get(p)?.issues ?? []).filter((i) => i.severity === "error"))).toEqual([]);
    for (const p of parts) if (p !== "moss/mac-calendar") await opened.registry.setEnabled(p, false);
    mcp = new PluginMcp({ registry: opened.registry, host: ph.host, self: () => "Studio", computers: () => ["Studio"], stdio });
    await mcp.refresh();
    await until("its tools to be listed", () => mcp!.toolListing().length > 0);
    expect(ph.triggers.offered().map((t) => t.type)).toEqual(["calendar"]);
    // (Nothing but ordinary calls: the one that makes macOS ask is the person's press alone.)
    await expect(ph.triggers.check("calendar", {})).rejects.toThrow("Calendar can't be watched: macOS doesn't let MOSS Connect do this yet. The person allows it by connecting this app in MOSS, or in System Settings › Privacy & Security › Calendars.");
    allowed = true;
    expect(await ph.triggers.check("calendar", { before: "1h" })).toMatchObject({ summary: "1 hour before each appointment in Calendar", fields: { before: "1h" } });
    // Nothing is waited for before a routine does.
    expect(asked).toEqual(["call calendar.events", "call calendar.events"]);
    table = { [mcp.toolListing()[0]!.server]: { find_events: "ask" } };
    await expect(ph.triggers.check("calendar", {})).rejects.toThrow("Always allow");
    table = {};
    await ph.triggers.arm("calendar", "r_1", { before: "1h" });
    await until("it waits for a change", () => news !== undefined);
    // One call waits, and another is answered beside it.
    expect(await ph.triggers.check("calendar", {})).toMatchObject({ summary: "10 minutes before each appointment in Calendar" });
    // (Its moment is a second from now: later than the routine, as it has to be.)
    events.push({ id: "E1", title: "Review", start: new Date(Date.now() + 3_600_000 + 1_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString(), allDay: false, calendar: "Work" });
    at++;
    news!();
    await until("the routine to start", () => fired.length === 1);
    expect(fired[0]!.slice(0, 2)).toEqual(["r_1", "calendar"]);
    expect(String(fired[0]![2])).toStartWith("An appointment in Calendar.\n\nReview\n");
    expect([...new Set(asked)].sort()).toEqual(["call calendar.events", "call calendar.watch"]);
  } finally {
    news?.();
    mcp?.close();
    await ph.close();
    await stdio.close();
    opened.close();
    await new Promise((done) => connect.close(done));
  }
}, 60_000);
