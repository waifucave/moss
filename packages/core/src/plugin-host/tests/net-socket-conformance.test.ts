// The SDK's own checks of a keyed socket (`runKeyedSocketConformance`), asked of MOSS's: the worker's object, its messages,
// the daemon's channel and the real keyed socket under the plugin API's handler. The kit's servers are plain ones on
// loopback, which MOSS opens no socket to, so each stands under a public `wss` name whose connection the test makes.
import { expect, test } from "bun:test";
import { formatConformanceReport, KEYED_SOCKET_CASES, runKeyedSocketConformance } from "@waifucave/clover-provider-conformance";
import { defaultWsConnect, type KeyedSocketConfig } from "@waifucave/clover-provider-runtime";
import type { ApiRouter } from "../../contracts/plugin-host";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { modelPluginApiHandlers } from "../../runtime-sdk/model-plugins/plugin-api";
import { InvocationTable } from "../invocations";
import { loopbackPeers } from "../link";
import { socketChannel } from "../socket-daemon";
import { SOCKET_LIMITS } from "../socket-wire";
import { WorkerSockets } from "../socket-worker";

const LOOPBACK = "127.0.0.1", NAME = "kit.example.test";

function mossSocket(config: Pick<KeyedSocketConfig, "hosts" | "auth" | "idleTimeoutMs">) {
  const auth = Object.entries(config.auth ?? {});
  const capabilities = config.hosts.map((h) => `network:${h.replace(LOOPBACK, NAME)}`);
  const record = {
    id: "acme-talk", enabled: true, state: "running", capabilities, granted: capabilities,
    manifest: { auth: auth.map(([secret, a]) => ({ method: "api-key", secret, ...(a.placement !== undefined ? { placement: a.placement } : {}) })) },
  } as unknown as PluginRecord;
  const handlers = modelPluginApiHandlers({
    registry: { get: () => record }, secret: async () => undefined,
    tokens: (_id, name) => config.auth![name]!.source,
    socketConnect: (_host, port, o) => defaultWsConnect(LOOPBACK, port, { ...o, tls: false }),
  });
  const router: ApiRouter = (call) => handlers["net.socket"]!({ pluginId: record.id, process: "shared", caller: call.caller, record, path: "net.socket" } as never, call.args as unknown[]) as Promise<unknown>;
  const [daemon, worker] = loopbackPeers();
  const channel = socketChannel({ process: "shared", router, invocations: new InvocationTable(), send: (m, p) => daemon.notify(m, p), limits: { idleMs: config.idleTimeoutMs ?? SOCKET_LIMITS.idleMs } });
  for (const [m, fn] of Object.entries(channel.methods)) daemon.handle(m, (p: unknown) => fn(p, { caller: { kind: "core" } } as never));
  const sockets = new WorkerSockets(worker);
  return (url: string, init = {}, options = {}) => sockets.socket(record.id, undefined, [url.replace(`ws://${LOOPBACK}`, `wss://${NAME}`), init, options]);
}

test("MOSS's socket passes the SDK's checks of one", async () => {
  const report = await runKeyedSocketConformance("MOSS's net.socket", mossSocket);
  if (!report.ok) throw new Error(formatConformanceReport(report, KEYED_SOCKET_CASES));
  expect(report.outcomes.map((o) => o.id)).toEqual(KEYED_SOCKET_CASES.map((c) => c.id));
  // Stricter than the kit asks: a plain socket is refused to this computer's loopback too.
  const plain = mossSocket({ hosts: ["127.0.0.1:9"] });
  await expect(plain("ws://localhost:9/")).rejects.toMatchObject({ code: "insecure_url" });
}, 60_000);
