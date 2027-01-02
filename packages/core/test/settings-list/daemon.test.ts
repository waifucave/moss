// The one settings list on a real daemon with its links and this environment's node (temp home, the test keychain): the
// hello names `settings.list`; the terminal and the app read this environment's list from the engine's own handlers and
// change entries through them; the level's raise is held to the list's rule by the real registry.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, SETTINGS_LIST_FEATURE, SETTINGS_SECRET_FEATURE, type WritableSocket } from "@waifucave/moss-protocol";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../src/auth/secret-store";
import { Drivers } from "../../src/bots/tests/fixtures";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { mossCall } from "../../src/ipc/moss-client";
import { MemoryNetwork } from "../../src/links/memory-wire";

setDefaultTimeout(60_000);

/** The app's connection: its hello, then requests. */
async function appConn(path: string, token: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: unknown; error?: { code: number; message: string } }) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); } else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: { ok: true } })); } },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = (method: string, params?: unknown) => { const id = next++; writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params })); return new Promise<{ result?: any; error?: { code: number; message: string } }>((r) => pending.set(id, r)); };
  const hello = await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "settings-list-test", features: [] });
  return { hello, request, close: () => socket.end() };
}

type Entry = { id: string; section: string; value?: unknown; change: string; kind: string; set?: boolean; choices?: { value: unknown; confirm?: true }[] };
type Listed = { computers: { computer: string; self: boolean; entries: Entry[] }[] };

describe("the settings list on a real daemon", () => {
  let daemon: RunningDaemon | undefined;
  let app: Awaited<ReturnType<typeof appConn>> | undefined;
  afterEach(async () => { app?.close(); app = undefined; await daemon?.stop(); daemon = undefined; });

  test("read and changed through the engine's own handlers, from the terminal and the app", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-settings-list-")));
    const home = join(root, "Studio");
    const net = new MemoryNetwork();
    daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(root, "secrets.json")), agentProvider: null, appPeer: "none",
      links: { wire: (k) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "macos" } },
      parts: {
        userHome: join(root, "Studio-user"),
        node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
        bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: [] }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
        agents: false,
      },
    });
    await daemon.mossParts.ready;
    app = await appConn(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));
    expect(app.hello.error).toBeUndefined();
    expect((app.hello.result as { features: string[] }).features).toEqual(expect.arrayContaining([SETTINGS_LIST_FEATURE, SETTINGS_SECRET_FEATURE]));
    const cli = { role: "cli" as const, token: daemon.tokens.harness, clientName: "settings-list-test" };

    const listed = (await mossCall(daemon.socketPath, cli, "settings.list", {})) as Listed;
    const here = listed.computers.find((c) => c.self)!;
    expect(here.computer).toBe("Studio");
    const ids = here.entries.map((e) => e.id);
    for (const id of ["devices.main", "links.relay", "screen.permissions", "ui.appearance", "computer.level", "computers.mode"]) expect([id, ids.includes(id)]).toEqual([id, true]);
    // In the pages' order.
    const order = ["account", "keys", "models", "devices", "appearance", "notifications", "plugins", "tools", "levels"];
    // The default model sits in its own section, not under Keys.
    expect(here.entries.find((e) => e.id === "model.default")?.section).toBe("models");
    const ranks = here.entries.map((e) => order.indexOf(e.section)).filter((r) => r >= 0);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    const pointer = "computer.attachedPointer";
    const small = ids.indexOf("computer.smallWindow");
    if (small < 0) {
      expect(ids).not.toContain(pointer);
    } else {
      expect(here.entries[small + 1]).toMatchObject({ id: pointer, section: "opensky", kind: "toggle", value: true });
      const off = await app.request("settings.set", { computer: "Studio", id: pointer, value: false });
      expect(off.result?.entry.value).toBe(false);
      expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")).attachedPointer).toBe(false);
      const refreshed = (await mossCall(daemon.socketPath, cli, "settings.list", {})) as Listed;
      const entries = refreshed.computers.find((c) => c.self)!.entries;
      expect(entries.find((e) => e.id === pointer)?.value).toBe(false);
      expect(entries.find((e) => e.id === "computer.smallWindow")?.value).toBe(true);
    }

    // The terminal changes Light or dark: the app's ui.settings reads it.
    const set = (await mossCall(daemon.socketPath, cli, "settings.set", { computer: "Studio", id: "ui.appearance", value: "dark" })) as { applied: boolean; entry: Entry };
    expect([set.applied, set.entry.value]).toEqual([true, "dark"]);
    expect(((await app.request("ui.settings", {})).result as { appearance: string }).appearance).toBe("dark");

    // How agents reach your other environments writes settings.json; the next read says so.
    await app.request("settings.set", { computer: "Studio", id: "computers.mode", value: "by-folder" });
    expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")).computers?.mode).toBe("by-folder");
    expect(here.entries.find((e) => e.id === "coding.toolType")?.value).toBe("normal");
    for (const value of ["script", "normal"]) {
      const changedTools = await app.request("settings.set", { computer: "Studio", id: "coding.toolType", value });
      expect(changedTools.result?.entry.value).toBe(value);
      expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))).toMatchObject({ computers: { mode: "by-folder" }, toolTypes: { coding: value } });
    }

    // How the command check is asked: the decision model first until the person says otherwise, kept in settings.json.
    expect(here.entries.find((e) => e.id === "model.reviewer.way")?.value).toBe("decisions");
    const way = (await mossCall(daemon.socketPath, cli, "settings.set", { computer: "Studio", id: "model.reviewer.way", value: "chat" })) as { entry: Entry };
    expect(way.entry.value).toBe("chat");
    expect(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")).reviewer?.way).toBe("chat");

    // The level: from the app, a raise to Fully automatic without confirmed is refused; the old choices are refused.
    const refused = await app.request("settings.set", { computer: "Studio", id: "computer.level", value: "automatic" });
    expect(refused.error?.message).toContain("Fully automatic needs your confirmation");
    const old = await app.request("settings.set", { computer: "Studio", id: "computer.level", value: "read-only" });
    expect(old.error).toBeDefined();
    // With confirmed from the app, and from the terminal on its own environment as it is.
    expect((await app.request("settings.set", { computer: "Studio", id: "computer.level", value: "automatic", confirmed: true })).error).toBeUndefined();
    await app.request("settings.set", { computer: "Studio", id: "computer.level", value: "ask-risky" });
    const byCli = (await mossCall(daemon.socketPath, cli, "settings.set", { computer: "Studio", id: "computer.level", value: "automatic" })) as { entry: Entry };
    expect(byCli.entry.value).toBe("automatic");

    // Another environment the list doesn't know is not found.
    expect((await app.request("settings.set", { computer: "Nowhere", id: "ui.appearance", value: "dark" })).error?.message).toContain("no environment named Nowhere");
  });
});
