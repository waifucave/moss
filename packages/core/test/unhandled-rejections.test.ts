// What the engine does with a promise that was rejected and that nothing handled: one line in its log, a count in
// `daemon.status`, and it goes on. `bun test` itself fails a row on a real unhandled rejection, so the rows hand the
// guard the event the way the process does (`process.emit`), and the program-level row runs a small program of its own.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { TokenAuthority } from "../src/auth/tokens";
import { FileSecretStore } from "../src/auth/secret-store";
import { startIpcServer } from "../src/ipc/server";
import { SessionStore } from "../src/sessions/store";
import { installUnhandledRejectionGuard, uninstallUnhandledRejectionGuard, unhandledErrorCount } from "../src/unhandled-rejections";

class Client {
  private decoder = new LineDecoder();
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  private socket!: Awaited<ReturnType<typeof Bun.connect>>;
  private writer!: ConnWriter;

  static async connect(socketPath: string): Promise<Client> {
    const c = new Client();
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
        drain() { c.writer.onDrain(); },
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

/** An IPC server on a temp home (no engine, no Keychain), and a harness client said hello on it. */
async function serve() {
  const home = mkdtempSync(join(tmpdir(), "moss-unhandled-"));
  const authority = new TokenAuthority(new FileSecretStore(join(home, "test-secrets")));
  const tokens = await authority.ensureTokens();
  const server = startIpcServer({ socketPath: join(home, "core.sock"), serverVersion: "test", tokens: authority, store: new SessionStore(home) });
  const client = await Client.connect(join(home, "core.sock"));
  await client.request(METHODS.hello, { protocolVersion: PROTOCOL_VERSION, role: "harness", token: tokens.harness, clientName: "unhandled-rejections-test" });
  return { client, stop: () => { client.close(); server.stop(); } };
}

/** What the process does on a rejection nobody handled: its `unhandledRejection` event. */
const strayRejection = (reason: unknown): void => void process.emit("unhandledRejection", reason, Promise.resolve());

let stops: (() => void)[] = [];
afterEach(() => {
  uninstallUnhandledRejectionGuard();
  for (const s of stops.splice(0)) s();
});

describe("a promise rejected with nothing to handle it", () => {
  test("a rejection nobody handles is logged once and the engine still answers a request afterwards", async () => {
    const lines: string[] = [];
    installUnhandledRejectionGuard((line) => lines.push(line));
    const { client, stop } = await serve();
    stops.push(stop);

    // A made-up key rides in the message: the line must not carry it.
    strayRejection(Object.assign(new Error("the call failed for sk-live-abcdefghijklmnop1234"), { name: "ContractError" }));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("unhandled rejection: ContractError: the call failed for [redacted]");
    expect(lines[0]).toContain(" at ");
    expect(lines[0]).not.toContain("sk-live");
    expect(lines[0]).not.toContain("\n");

    const status = await client.request(METHODS.daemonStatus, {});
    expect(status.result.version).toBe("test");
    // A rejection that is not an error says its kind, never what it holds.
    strayRejection({ authorization: "dummy-value", body: "dummy-body" });
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe("unhandled rejection: a value that is not an error (object)");
    strayRejection("dummy-text");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe("unhandled rejection: a value that is not an error (string)");
  });

  test("the status count goes up after one", async () => {
    installUnhandledRejectionGuard(() => {});
    const { client, stop } = await serve();
    stops.push(stop);
    const before = (await client.request(METHODS.daemonStatus, {})).result.unhandledErrors;
    expect(before).toBe(unhandledErrorCount());
    strayRejection(new Error("one"));
    const after = (await client.request(METHODS.daemonStatus, {})).result.unhandledErrors;
    expect(after).toBe(before + 1);
  });

  test("a program that installs the guard logs one line for a rejection nobody handles and keeps running", async () => {
    const run = Bun.spawn([process.execPath, join(import.meta.dir, "helpers", "unhandled-probe.ts"), "guard"], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    expect(code).toBe(0);
    expect(out.trim()).toBe("still running");
    const said = err.split("\n").filter((l) => l.startsWith("unhandled rejection:"));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("Error: nothing handles this");
  });
});
