// The halves of screen viewing joined (the owner's remote screen, point 1): two real engines, each a `startDaemon` on a home of its own,
// paired as a person pairs them; the watched one's `ScreenHost` drives the helper it is given, the watching one's app connection opens the
// session and its two streams as MOSS's window does, and the viewer both apps share takes the pictures and sends the input.
//
// `joined.test.ts` runs it on an in-memory link with a stand-in helper; `joined-real.row.ts` (CI only) with the built `moss-link` on
// loopback and the real `moss-screen`. Nothing here draws a window; the pictures are counted, not decoded.
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS, STREAM_EVENT_NOTIFICATION, type ScreenDisplay, type WritableSocket } from "@waifucave/moss-protocol";
import { ScreenViewer, type Decoders, type ViewerOptions } from "../../../plugin-sdk/src/screen-viewer";
import { catalogPointDecl } from "../../../plugin-sdk/src/catalogs/index";
import { FileSecretStore } from "../../src/auth/secret-store";
import { Drivers } from "../../src/bots/tests/fixtures";
import { FakePluginRegistry } from "../../src/contracts/fakes/plugin-registry";
import type { AgentBackend } from "../../src/contracts/agent-backend";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { KeychainValues, memoryVault, MossSecretStore } from "../../src/secrets/moss-secret-store";
import type { ScreenHelperStart } from "../../src/screen/helper";

type Json = Record<string, unknown>;

/** A raw app connection: requests by id, the engine's own pings answered, and every notification handed on. */
async function connect(path: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Json) => void>();
  const hears = new Set<(m: Json) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Json;
        if (typeof m["method"] === "string" && m["id"] !== undefined) { writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m["id"], result: {} })); continue; }
        if (typeof m["id"] === "number") { pending.get(m["id"])?.(m); pending.delete(m["id"]); } else for (const h of [...hears]) h(m);
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  return {
    hears,
    async call<T>(method: string, params?: unknown): Promise<T> {
      const id = next++;
      const answered = new Promise<Json>((r) => pending.set(id, r));
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      const r = await answered;
      if (r["error"] !== undefined) throw new Error(`${method}: ${JSON.stringify(r["error"])}`);
      return r["result"] as T;
    },
    close() { socket.end(); },
  };
}
export type AppConn = Awaited<ReturnType<typeof connect>>;

export const waitFor = async <T>(what: string, f: () => Promise<T | undefined | false> | T | undefined | false, ms = 60_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(15);
  }
};

export interface JoinedOptions {
  root: string;
  /** The built `moss-link`, each engine's own on loopback with no relay and no lookup; left out, an in-memory link. */
  linkBinary?: string;
  /** The watched computer's screen helper. */
  helper?: ScreenHelperStart;
  /** The plugins both have. */
  plugins?: ConstructorParameters<typeof FakePluginRegistry>[0]["plugins"];
  /** The coding agents an engine has; none left out. */
  backends?: (name: string) => AgentBackend[];
}

export interface JoinedEngine { daemon: RunningDaemon; app: AppConn; home: string; /** Another program's window here. */ join(surface: "moss"): Promise<AppConn> }

/** The watching engine ("Desk") and the watched one ("Studio"), paired and linked. `again`: an engine stopped and started on its home. */
export async function joinEngines(o: JoinedOptions): Promise<{ desk: JoinedEngine; studio: JoinedEngine; again(e: JoinedEngine): Promise<JoinedEngine>; stop(): Promise<void> }> {
  const net = new MemoryNetwork();
  const running: JoinedEngine[] = [];
  /** Each engine's keys, which outlast it. */
  const keys = new Map<string, ReturnType<typeof memoryVault>>();
  const start = async (name: string, helper: ScreenHelperStart | undefined): Promise<JoinedEngine> => {
    const home = join(o.root, name);
    const vault = keys.get(name) ?? memoryVault();
    keys.set(name, vault);
    const user = join(o.root, `${name}-user`);
    mkdirSync(user, { recursive: true });
    const links: NonNullable<Parameters<typeof startDaemon>[0]>["links"] = {
      ...(o.linkBinary === undefined ? { wire: (k) => net.endpoint(k.publicKey) } : { binary: o.linkBinary, sidecar: { relay: "disabled" as const, n0Lookup: false, bind: "127.0.0.1:0" } }),
      handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name, os: "macos" },
    };
    const daemon = await startDaemon({
      home, secrets: new FileSecretStore(join(home, "secrets.json")), contractSecrets: new MossSecretStore({ home, values: new KeychainValues(vault), status: { backend: "memory", plaintext: false, state: "unlocked" } }), agentProvider: null, appPeer: "none", links,
      parts: {
        userHome: user,
        node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
        bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: structuredClone(o.plugins ?? []) }), drivers: () => new Drivers().factory, defaultModel: () => ({ model: "winter-test/calls" }) },
        agents: { defaultModel: () => "winter-test/calls", backends: () => o.backends?.(name) ?? [] },
        // The watching engine runs from source and has no helper of its own, as a computer without one.
        ...(helper === undefined ? {} : { screen: { helper } }),
      },
    });
    await daemon.mossParts.ready;
    const app = await connect(daemon.socketPath), hello = { protocolVersion: MOSS_PROTOCOL_VERSION, clientName: "joined-screen", features: [] }, token = (): string => readFileSync(join(home, "run", "app.token"), "utf8");
    await app.call(METHODS.hello, { ...hello, role: "app", token: token() });
    const engine: JoinedEngine = { daemon, app, home, join: async (surface) => {
      const conn = await connect(daemon.socketPath);
      await conn.call(METHODS.hello, { ...hello, role: "app", token: token(), surface });
      return conn;
    } };
    running.push(engine);
    return engine;
  };
  const stop = async (): Promise<void> => {
    for (const e of running.splice(0)) {
      e.app.close();
      await e.daemon.stop();
    }
  };
  const again = async (e: JoinedEngine): Promise<JoinedEngine> => {
    running.splice(running.indexOf(e), 1);
    e.app.close();
    await e.daemon.stop();
    return start(basename(e.home), basename(e.home) === "Studio" ? o.helper : undefined);
  };
  try {
    const desk = await start("Desk", undefined);
    const studio = await start("Studio", o.helper);
    const begun = await desk.app.call<{ qr: string }>("device.pair.begin", {});
    await studio.app.call("device.pair.join", { code: begun.qr });
    const broker = desk.daemon.mossParts.broker()!;
    const card = await waitFor("the add card", () => broker.cards().find((c) => c.change === "device-add"));
    const said = await broker.answer(card.id, { optionId: "approve", hash: card.hash, proof: { via: "sealed-frame", frame: broker.frameChannel(card.id)!, input: "click", at: Date.now() } }, { role: "app" });
    if (said !== "accepted") throw new Error(`the add card's yes: ${String(said)}`);
    const names = async (e: JoinedEngine) => (await e.app.call<{ devices: { name: string }[] }>("device.list", {})).devices.map((d) => d.name).sort().join();
    await waitFor("both engines listing each other", async () => (await names(desk)) === "Desk,Studio" && (await names(studio)) === "Desk,Studio");
    return { desk, studio, again, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** Decoders that take each frame at once and show its size: what is measured is everything before a real decoder. */
export function countingDecoders(size: () => { width: number; height: number } = () => ({ width: 2, height: 2 })): Decoders {
  class Decoder {
    state = "unconfigured";
    decodeQueueSize = 0;
    constructor(private readonly o: { output(f: unknown): void }) {}
    configure(): void { this.state = "configured"; }
    decode(c: { timestamp: number }): void {
      const { width, height } = size();
      queueMicrotask(() => { if (this.state === "configured") this.o.output({ timestamp: c.timestamp, displayWidth: width, displayHeight: height, close() {} }); });
    }
    close(): void { this.state = "closed"; }
  }
  class Chunk { readonly timestamp: number; constructor(i: { timestamp: number }) { this.timestamp = i.timestamp; } }
  return {
    decodeImage: async () => ({ image: {} as CanvasImageSource, ...size(), close() {} }),
    VideoDecoder: Decoder as unknown as typeof VideoDecoder,
    EncodedVideoChunk: Chunk as unknown as typeof EncodedVideoChunk,
  };
}

/** Watches `display` of `computer` from `app`'s engine, as MOSS's window does: the watch, then a stream each way, into the shared viewer. */
export async function openView(app: AppConn, computer: string, display: ScreenDisplay, hooks: Pick<ViewerOptions, "draw" | "onState" | "onCursor" | "onNumbers" | "decoders" | "moveEveryMs">, preview = false): Promise<{ viewer: ScreenViewer; session: string; relayed: boolean; stills: boolean }> {
  const a = await app.call<{ session: string; window: number; relayed?: true; mode?: "stills" }>("screen.remote.watch", { computer, display: display.id, ...(preview ? { preview: true } : {}) });
  const early: Json[] = [];
  let feed: ((e: Json) => void) | undefined;
  const hear = (m: Json): void => {
    if (m["method"] !== STREAM_EVENT_NOTIFICATION) return;
    if (feed === undefined) early.push(m["params"] as Json);
    else feed(m["params"] as Json);
  };
  app.hears.add(hear);
  const down = (await app.call<{ stream: string }>("stream.open", { name: `screen.remote/${a.session}`, dir: "from" })).stream;
  const up = (await app.call<{ stream: string }>("stream.open", { name: `screen.remote/${a.session}`, dir: "into" })).stream;
  const viewer = new ScreenViewer({
    ...hooks, display, window: a.window, relayed: a.relayed === true, stills: a.mode === "stills",
    send: async (bytes) => { await app.call("stream.write", { stream: up, data: Buffer.from(bytes).toString("base64") }); },
    stop: async () => {
      app.hears.delete(hear);
      await app.call("screen.remote.stop", { session: a.session }).catch(() => undefined);
    },
  });
  feed = (e) => {
    if (e["stream"] !== down) return;
    if (e["type"] === "chunk") {
      const bytes = new Uint8Array(Buffer.from(e["data"] as string, "base64"));
      viewer.feed(bytes);
      void app.call("stream.ack", { stream: down, bytes: bytes.byteLength }).catch(() => undefined);
    } else viewer.lost();
  };
  for (const e of early.splice(0)) feed(e);
  return { viewer, session: a.session, relayed: a.relayed === true, stills: a.mode === "stills" };
}
