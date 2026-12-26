// A fresh installation whose build carries the local model's engine and not the model (the owner, 2026-12-24): a real daemon on a new home, both apps
// connected, and a made-up model on a server of this computer in place of the release. What a person sees until it is here, and what goes wrong on the way.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineEndpoint } from "@waifucave/moss-protocol/rendezvous";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { writeLocalEngineManifest } from "@waifucave/clover-provider-runtime";
import { FileSecretStore } from "../../src/auth/secret-store";
import { KeychainValues, memoryVault, MossSecretStore } from "../../src/secrets/moss-secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import type { ModelFilesOptions } from "../../src/local-model/files";
import { LOCAL_MODEL_LIMIT } from "../../src/local-model/model";
import { modelFolder, modelsRoot } from "../../src/local-model/where";
import { cleanUp, fileServer, madeUp, madeUpModel, until, type FileServer } from "./helpers";

setDefaultTimeout(90_000);

const WEIGHTS = madeUp("small.gguf", 400_000), EYES = madeUp("eyes.gguf", 50_000);
const model = madeUpModel({ weights: WEIGHTS, vision: EYES });

async function appConn(path: string, token: string, clientName: string) {
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: await engineEndpoint(path), socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (typeof m.id === "number" && m.method === undefined) { pending.get(m.id)?.(m); pending.delete(m.id); } else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} })); } },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket as unknown as WritableSocket);
  const request = async (method: string, params?: unknown): Promise<any> => {
    const id = next++;
    writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
    const m = await new Promise<{ result?: any; error?: { message: string } }>((r) => pending.set(id, r));
    if (m.error !== undefined) throw new Error(`${method}: ${m.error.message}`);
    return m.result;
  };
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName, features: [] });
  const row = async (id: string) => (await request("settings.list", {})).computers.find((c: { self: boolean }) => c.self)?.entries.find((e: { id: string }) => e.id === id) as { value: unknown; help: string; choices: { value: string; title: string }[] } | undefined;
  return {
    request, close: () => socket.end(), row,
    /** The one line in Settings: where the files stand, in its words. */
    line: async () => { const r = await row("model.localFiles"); return r?.choices.find((c) => c.value === r.value)?.title; },
    set: (id: string, value: unknown) => request("settings.set", { computer: "Studio", id, value }),
  };
}

describe("the first start, with the model still to come", () => {
  let daemon: RunningDaemon | undefined;
  let apps: Awaited<ReturnType<typeof appConn>>[] = [];
  let root: string | undefined;
  afterEach(async () => {
    for (const a of apps) a.close();
    apps = [];
    await daemon?.stop();
    daemon = undefined;
    if (root !== undefined) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await cleanUp();
  });

  async function install(files: Partial<ModelFilesOptions>) {
    const s = await fileServer({ "small.gguf": WEIGHTS, "eyes.gguf": EYES });
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-first-start-")));
    const home = join(root, "Studio"), log = join(root, "engine.log"), dir = join(root, "MOSS", "local-model");
    // What a build carries: the engine, the licence text and what the model is.
    mkdirSync(join(dir, "engine"), { recursive: true });
    mkdirSync(join(dir, "model"));
    writeFileSync(join(dir, "model", "LICENSE"), "");
    writeLocalEngineManifest(dir, model);
    const program = join(dir, "engine", process.platform === "win32" ? "llama-server.exe" : "llama-server");
    writeFileSync(program, `#!/bin/sh\nFAKE_LOG='${log}' exec '${process.execPath}' '${join(import.meta.dir, "fake-llama-server.mjs")}' "$@"\n`);
    chmodSync(program, 0o755);
    // This environment's own key, the same over a restart.
    mkdirSync(home);
    const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });
    const start = async () => {
      const net = new MemoryNetwork();
      daemon = await startDaemon({
        home, localModelDir: dir, secrets: new FileSecretStore(join(root!, "secrets.json")), contractSecrets, appPeer: "none",
        localModelFiles: { model, files: { fetch: s.fetch, conditions: async () => undefined, free: async () => 100 * 1024 ** 3, waits: { firstMs: 60_000, lookMs: 5, againMs: 20, brokeMs: 20 }, ...files } },
        links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
        parts: { userHome: join(root!, "Studio-user"), agents: false },
      });
      await daemon.mossParts.ready;
      const token = readFileSync(join(home, "run", "app.token"), "utf8");
      apps = [await appConn(daemon.socketPath, token, "MOSS"), await appConn(daemon.socketPath, token, "MOSS Code")];
      await until(async () => (await apps[0]!.line()) !== undefined);
      // Settings reads the files themselves; setup has the model, or why not, once the service has followed them.
      await until(async () => { const now = await apps[0]!.request("setup.state", {}); return (now.localModel ?? now.localNotHere) !== undefined; });
      return apps as [(typeof apps)[0], (typeof apps)[0]];
    };
    return { s, home, start, folder: modelFolder(home, model) };
  }

  /** What the bot's conversation shows for a message: an answer, or why there is none. */
  async function say(app: (typeof apps)[0], text: string): Promise<string> {
    const { bots } = await app.request("bot.list", {});
    const session = bots[0].mainSession as string;
    const said = async (): Promise<string[]> => (await app.request("session.history", { id: session, limit: 100 })).events.filter((e: { type: string }) => e.type === "assistant_message" || e.type === "agent_error").map((e: { text?: string; message?: string }) => e.text ?? e.message ?? "");
    const before = (await said()).length;
    try { await app.request("session.send", { id: session, message: { text, clientMessageId: crypto.randomUUID() } }); } catch (err) { return (err as Error).message; }
    await until(async () => (await said()).length > before, 30_000);
    return (await said()).at(-1) ?? "";
  }

  test("until it is here every place says so and offers another way; both apps ask at once and it comes once, over a connection that breaks; then the bot answers", async () => {
    const { s, start, folder, home } = await install({});
    const [moss, code] = await start();

    // The guide promises nothing: no local model, and where it stands in a sentence.
    const state = await moss.request("setup.state", {});
    expect([state.ready, state.localModel, state.localNotHere]).toEqual([false, undefined, "The local model isn't on this environment yet. MOSS downloads it by itself in a few minutes."]);
    expect(await say(moss, "hello there")).toContain("The local model isn't on this environment yet. MOSS downloads it by itself in a few minutes. Until it is here, add a model provider, by key or by signing in, in Settings or the setup guide.");
    expect((await moss.request("models.list", {})).models.some((m: { id: string }) => m.id.startsWith("local/"))).toBe(false);
    expect(await moss.line()).toBe("Starts by itself in a few minutes");
    expect((await moss.row("model.local"))!.help).toContain(LOCAL_MODEL_LIMIT);
    expect(s.asked).toEqual([]);

    // Both apps, at the same moment.
    s.slowMs = 3;
    s.breakAfter(120_000);
    await Promise.all([moss.set("model.localFiles", "on"), code.set("model.localFiles", "on")]);
    // What the wait saw: the connection breaks soon after, and the line then says so for a moment.
    let coming = "";
    await until(async () => (coming = (await code.line()) ?? "").startsWith("Downloading"));
    expect(coming).toMatch(/^Downloading, \d+% of 439\.5 KB$/);
    await until(async () => (await code.line())?.startsWith("On this environment") === true);
    expect(await Promise.all([moss.line(), code.line()])).toEqual(["On this environment, 439.5 KB", "On this environment, 439.5 KB"]);
    // Once: what the connection had brought before it broke wasn't asked for again.
    expect(s.asked.map((a) => a.replace(/\d+$/, "N"))).toEqual(["small.gguf", "small.gguf from N", "eyes.gguf"]);
    expect(readdirSync(modelsRoot(home))).toHaveLength(1);
    expect(readFileSync(join(folder, "small.gguf")).equals(WEIGHTS)).toBe(true);

    // The files are here a moment before the model can answer: its door is opened first, and setup offers it then.
    let now = await moss.request("setup.state", {});
    await until(async () => (now = await moss.request("setup.state", {})).localModel !== undefined);
    expect([now.localModel?.name, now.localNotHere]).toEqual([model.displayName, undefined]);
    if (process.platform !== "win32") expect(await say(moss, "and now")).toBe("Local: and now");

    // An update's restart: it is still here, and nothing is asked.
    for (const a of apps) a.close();
    await daemon!.stop();
    const asked = s.asked.length;
    const [again] = await start();
    expect(await again.line()).toBe("On this environment, 439.5 KB");
    expect((await again.request("setup.state", {})).localModel?.model).toBe(`local/${model.id}`);
    expect(s.asked).toHaveLength(asked);

    // Removed, and it stays so over a restart.
    await again.set("model.localFiles", "removed");
    expect([await again.line(), existsSync(folder), (await again.request("setup.state", {})).localModel]).toEqual(["Not on this environment", false, undefined]);
  });

  test("another file than the one named, and a disk with too little room: neither is ever run, and Settings says it plainly", async () => {
    let free = 1024 ** 3;
    const { s, start, folder } = await install({ free: async () => free, waits: { firstMs: 1, lookMs: 5, againMs: 60_000, brokeMs: 20 } });
    const [moss] = await start();
    await until(async () => (await moss.line())?.startsWith("It needs") === true);
    expect(await moss.line()).toBe("It needs 3 GB of free space, and there is 1.0 GB.");
    expect((await moss.request("setup.state", {})).localNotHere).toBe("The local model isn't on this environment yet. It needs 3 GB of free space, and there is 1.0 GB.");
    expect(s.asked).toEqual([]);

    free = 10 * 1024 ** 3;
    const other = Buffer.from(WEIGHTS);
    other[0]! ^= 1;
    s.put("small.gguf", other);
    await moss.set("model.localFiles", "on");
    await until(async () => (await moss.line())?.startsWith("What arrived") === true);
    expect(await moss.line()).toBe("What arrived isn't the right file, so it was thrown away.");
    expect([readdirSync(folder), (await moss.request("setup.state", {})).localModel]).toEqual([[], undefined]);

    s.put("small.gguf", WEIGHTS);
    await moss.set("model.localFiles", "on");
    await until(async () => (await moss.line())?.startsWith("On this environment") === true);
    expect(await moss.line()).toBe("On this environment, 439.5 KB");
  });
});
