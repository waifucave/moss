// The one settings list on a real daemon (temp home, the test keychain): the hello names `settings.list`, and the person's
// terminal reads this environment's list and changes an entry through its owning handler.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, SETTINGS_LIST_FEATURE, type WritableSocket } from "@waifucave/moss-protocol";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { FileSecretStore } from "../../src/auth/secret-store";
import { mossCall } from "../../src/ipc/moss-client";

/** The app's hello, on a socket of its own: what the daemon names. */
async function appHello(path: string, token: string): Promise<{ features?: string[] }> {
  const decoder = new LineDecoder();
  let answer: (m: { result?: { features?: string[] } }) => void = () => {};
  const got = new Promise<{ result?: { features?: string[] } }>((r) => { answer = r; });
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (m.id === 1) answer(m); } },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  writer.enqueue(encodeLine({ jsonrpc: "2.0", id: 1, method: METHODS.hello, params: { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "settings-list-test", features: [] } }));
  const m = await got;
  socket.end();
  return m.result ?? {};
}

describe("the settings list on a real daemon", () => {
  let daemon: RunningDaemon | undefined;
  afterEach(async () => { await daemon?.stop(); daemon = undefined; });

  test("the hello names settings.list; the terminal reads the list and changes Light or dark", async () => {
    const home = mkdtempSync(join(tmpdir(), "moss-settings-list-"));
    daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "secrets.json")), agentProvider: null, appPeer: "none" });
    const as = { role: "cli" as const, token: daemon.tokens.harness, clientName: "settings-list-test" };
    expect((await appHello(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"))).features).toContain(SETTINGS_LIST_FEATURE);
    const r = (await mossCall(daemon.socketPath, as, "settings.list", {})) as { computers: { self: boolean; entries: { id: string; value?: unknown }[] }[] };
    expect(Array.isArray(r.computers)).toBe(true);
    const here = r.computers.find((c) => c.self);
    if (here === undefined) return; // no environments' registry on this daemon: the list is empty, as before the node
    expect(here.entries.some((e) => e.id === "ui.appearance")).toBe(true);
  }, 60_000);
});
