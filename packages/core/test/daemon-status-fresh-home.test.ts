// `daemon.status` on a home whose settings name no provider model (a fresh install): the answer is `provider: null`, which the
// protocol's result schema (and so the CLI's `moss status`) accepts. With a model set, it names the provider and the model.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LineDecoder, encodeLine, METHODS, PROTOCOL_VERSION, ConnWriter, DaemonStatusResult, type WritableSocket } from "@waifucave/moss-protocol";
import { startDaemon, type RunningDaemon } from "../src/daemon";
import { FileSecretStore } from "../src/auth/secret-store";

/** Minimal raw NDJSON JSON-RPC client (each daemon test file here carries its own copy). */
class TestClient {
  private decoder = new LineDecoder();
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;
  private writer!: ConnWriter;

  static async connect(socketPath: string): Promise<TestClient> {
    const c = new TestClient();
    c.socket = await Bun.connect({
      unix: socketPath,
      socket: {
        data(_s, chunk) {
          for (const line of c.decoder.push(chunk)) {
            const msg = JSON.parse(line);
            if (msg.id !== undefined && c.pending.has(msg.id)) {
              c.pending.get(msg.id)!(msg);
              c.pending.delete(msg.id);
            }
          }
        },
        drain(_s) { c.writer.onDrain(); },
      },
    });
    c.writer = new ConnWriter(c.socket as unknown as WritableSocket);
    return c;
  }

  request(method: string, params?: unknown): Promise<any> {
    const id = this.nextId++;
    this.writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    return new Promise((resolve) => this.pending.set(id, resolve));
  }

  close(): void { this.socket.end(); }
}

let daemon: RunningDaemon | undefined;
afterEach(async () => {
  const stopping = daemon?.stop();
  daemon = undefined;
  await stopping;
});

async function statusOf(settings: Record<string, unknown> | undefined): Promise<unknown> {
  const home = mkdtempSync(join(tmpdir(), "moss-status-fresh-home-"));
  if (settings !== undefined) writeFileSync(join(home, "settings.json"), JSON.stringify(settings));
  daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "test-secrets")) });
  const c = await TestClient.connect(daemon.socketPath);
  const hello = await c.request(METHODS.hello, { protocolVersion: PROTOCOL_VERSION, role: "harness", token: daemon.tokens.harness, clientName: "status-tester" });
  expect(hello.error).toBeUndefined();
  const status = await c.request(METHODS.daemonStatus, {});
  c.close();
  expect(status.error).toBeUndefined();
  return status.result;
}

describe("daemon.status provider", () => {
  test("daemon.status on a home with no provider model answers provider: null, and the result parses", async () => {
    const result = await statusOf(undefined);
    expect((result as { provider: unknown }).provider).toBeNull();
    expect(DaemonStatusResult.safeParse(result).success).toBe(true);
  });

  test("daemon.status on a home with a provider model names the provider and the model", async () => {
    const result = await statusOf({ schemaVersion: 3, provider: { model: "codex-oauth/gpt-5.6-sol" } });
    const parsed = DaemonStatusResult.parse(result);
    expect(parsed.provider?.id).toBe("codex-oauth");
    expect(parsed.provider?.model).toBe("codex-oauth/gpt-5.6-sol");
  });
});
