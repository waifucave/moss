// A fresh home on a real daemon, with nothing set up: its bot answers, on the model MOSS runs itself (a stand-in for the
// engine here), the person can switch that off, and nothing of it is written over a choice of theirs.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "@waifucave/moss-protocol";
import { FileSecretStore } from "../../src/auth/secret-store";
import { startDaemon, type RunningDaemon } from "../../src/daemon";
import { MemoryNetwork } from "../../src/links/memory-wire";
import { cleanUp, madeUpModel, stagedFolder } from "./helpers";

setDefaultTimeout(60_000);

async function appConn(path: string, token: string) {
  const events: { type: string; sessionId?: string; text?: string | null }[] = [];
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: path, socket: {
    data(_s, chunk) { for (const l of decoder.push(chunk)) { const m = JSON.parse(l); if (typeof m.id === "number" && m.method === undefined) { pending.get(m.id)?.(m); pending.delete(m.id); } else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} })); else if (m.method !== undefined) events.push(m.params?.event ?? m.params); } },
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
  await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token, clientName: "local-model-test", features: [] });
  return { request, events, close: () => socket.end() };
}

// The stand-in is started as the engine's own file, which a script can be on macOS and Linux only.
(process.platform !== "win32" ? describe : describe.skip)("a fresh home, nothing set up", () => {
  let daemon: RunningDaemon | undefined;
  let app: Awaited<ReturnType<typeof appConn>> | undefined;
  let root: string | undefined;
  afterEach(async () => {
    app?.close(); app = undefined;
    await daemon?.stop(); daemon = undefined;
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    await cleanUp();
  });

  test("the bot answers; the model is listed and can be switched off and picked; the settings name no default until the person does", async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "moss-local-daemon-")));
    const home = join(root, "Studio");
    const log = join(root, "engine.log");
    const dir = stagedFolder();
    const server = join(dir, "engine", "llama-server");
    writeFileSync(server, `#!/bin/sh\nFAKE_LOG='${log}' exec '${process.execPath}' '${join(import.meta.dir, "fake-llama-server.mjs")}' "$@"\n`);
    chmodSync(server, 0o755);
    const net = new MemoryNetwork();
    daemon = await startDaemon({
      home, localModelDir: dir, localModelFiles: { model: madeUpModel() }, secrets: new FileSecretStore(join(root, "secrets.json")), appPeer: "none",
      links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
      parts: { userHome: join(root, "Studio-user"), agents: false },
    });
    await daemon.mossParts.ready;
    app = await appConn(daemon.socketPath, readFileSync(join(home, "run", "app.token"), "utf8"));

    const state = await app.request("setup.state", {});
    expect(state.ready).toBe(false);
    expect(state.default).toBeUndefined();
    const local = state.localModel as { model: string; name: string };
    expect(local.model).toStartWith("local/");
    const listed = await app.request("models.list", {});
    expect(listed.default).toBe(local.model);
    expect(listed.models.filter((m: { signedIn: boolean }) => m.signedIn).map((m: { id: string }) => m.id)).toEqual([local.model]);
    // Nothing runs until somebody writes.
    expect(existsSync(log)).toBe(false);

    const { bots } = await app.request("bot.list", {});
    const session = bots[0].mainSession as string;
    await app.request("session.attach", { id: session });
    await app.request("session.send", { id: session, message: { text: "hello there", clientMessageId: crypto.randomUUID() } });
    const said = async (): Promise<string[]> => (await app!.request("session.history", { id: session, limit: 100 })).events.filter((e: { type: string }) => e.type === "assistant_message" || e.type === "agent_error").map((e: { text?: string; message?: string }) => e.text ?? e.message ?? "");
    for (let i = 0; i < 300 && !(await said()).some((t) => t.startsWith("Local:")); i++) await Bun.sleep(50);
    expect(await said()).toContain("Local: hello there");
    // The first message waits for the model, and the bot's line says so while it does; the next one finds it loaded. Nothing of it is kept.
    const over = (n: number) => app!.events.filter((e) => e.type === "turn_completed").length >= n;
    const steps = () => app!.events.filter((e) => e.type === "turn_step" && e.text === "Loading the local model").length;
    for (let i = 0; i < 300 && !over(1); i++) await Bun.sleep(50);
    expect(steps()).toBe(1);
    await app.request("session.send", { id: session, message: { text: "and now?", clientMessageId: crypto.randomUUID() } });
    for (let i = 0; i < 300 && !over(2); i++) await Bun.sleep(50);
    expect(await said()).toContain("Local: and now?");
    expect(steps()).toBe(1);
    expect((await app.request("session.history", { id: session, limit: 100 })).events.filter((e: { type: string }) => e.type === "continuity_warning" || e.type === "turn_step" || e.type === "model_loads")).toEqual([]);
    const settings = () => JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { provider?: { model?: string }; localModel?: unknown };
    expect(existsSync(join(home, "settings.json")) ? settings().provider : undefined).toBeUndefined();

    const entry = async () => (await app!.request("settings.list", {})).computers.find((c: { self: boolean }) => c.self).entries.find((e: { id: string }) => e.id === "model.local");
    expect(await entry()).toMatchObject({ section: "models", kind: "toggle", value: true });
    await app.request("settings.set", { computer: "Studio", id: "model.local", value: false });
    expect((await entry()).value).toBe(false);
    expect((await app.request("setup.state", {})).localModel).toBeUndefined();
    expect((await app.request("models.list", {})).models.some((m: { id: string }) => m.id === local.model)).toBe(false);
    for (let i = 0; i < 100 && !readFileSync(log, "utf8").includes("stop"); i++) await Bun.sleep(20);
    expect(readFileSync(log, "utf8")).toContain("stop");

    await app.request("settings.set", { computer: "Studio", id: "model.local", value: true });
    // Picked on purpose: the person's own choice, written as any other.
    await app.request("settings.set", { computer: "Studio", id: "model.default", value: local.model });
    expect(settings().provider?.model).toBe(local.model);
    expect((await app.request("setup.state", {})).default).toMatchObject({ model: local.model, source: "chosen" });
  });
});
