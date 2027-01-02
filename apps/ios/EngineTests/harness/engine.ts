// A real engine for the iPhone apps' engine tests (lane IW): `startDaemon` from source on a temp home of its own, with the
// real link sidecar (`moss-link`) on a FIXED loopback port, no relay, nothing published, and the throwaway secrets file the
// core tests use. It plays the computer's person through its own app connection (shows a pairing, confirms the words and
// approves the sealed add card, raises a card, restarts the whole engine on the same home, revokes a device), and gives the
// bots and a coding session fake brains that answer at once:
//   * every bot's turn records `Reply: <the message>` and ends (a driver of this file's, no model);
//   * the coding session runs on a scripted fake agent backend (`FakeAgentBackend`) that says `Coding reply`.
//
// The simulator test drives it over a loopback TCP port (`--control-port`, default 8790), one JSON line per command
// ({id, cmd, ...}) answered by one line ({id, ok, result | error}). Nothing secret is printed: the QR goes only back over
// that socket to the test that asked for it.
//
// Run with `--preload packages/core/test/preload.ts` (temp roots, the throwaway keychain service). `--memory` uses an
// in-memory wire instead of the sidecar (to try the engine side on a machine with no moss-link; no phone can dial it).
import { mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../../..");
const core = join(repo, "packages/core");
const { startDaemon } = await import(join(core, "src/daemon"));
const { FileSecretStore } = await import(join(core, "src/auth/secret-store"));
const { routineFilePath } = await import(join(core, "src/routines/engine"));
const { FakePluginRegistry } = await import(join(core, "src/contracts/fakes/plugin-registry"));

/**
 * Stands in for a NEWER engine: one whose protocol has kinds of field, shapes and answers today's phone was never told about. Today's
 * engine only sends what its own protocol describes, so for the invented card alone (its `menu` field, a bare list) the card's
 * description is widened in this process; every other card is held to it as ever.
 */
const { Card: CardShape } = await import(Bun.resolveSync("@waifucave/moss-protocol", core));
const knownCard = CardShape._zod.run;
CardShape._zod.run = (payload: { value?: { fields?: { menu?: unknown } } }, ctx: unknown) => (Array.isArray(payload.value?.fields?.menu) ? payload : knownCard(payload, ctx));
const { FakeAgentBackend } = await import(join(core, "src/contracts/fakes/agent-backend"));
const { SystemClock } = await import(join(core, "src/clock/system-clock"));
const { MemoryNetwork } = await import(join(core, "src/links/memory-wire"));
const { MossSecretStore, KeychainValues, memoryVault } = await import(join(core, "src/secrets/moss-secret-store"));
// The browser's app port as a test plays it (the tabs a bot opens, the commands the engine sends the app): read-only use of the core's own fake.
const { FakeApp } = await import(join(core, "test/browser/fakes"));
const { catalogPointDecl } = await import(join(repo, "packages/plugin-sdk/src/catalogs/index"));
const { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS } = await import(Bun.resolveSync("@waifucave/moss-protocol", core));

const { startLaptop } = await import(join(import.meta.dir, "laptop"));
const { chatAgent } = await import(join(import.meta.dir, "chat-agent"));
const { PhoneFolderHarness } = await import(join(import.meta.dir, "phone-folder"));
const { ConnectorPageHarness } = await import(join(import.meta.dir, "connector-page"));
const connectorPage = new ConnectorPageHarness();
const phoneFolder = new PhoneFolderHarness();
const { CharacterHarness } = await import(join(import.meta.dir, "character"));
const character = new CharacterHarness();
const { LongChatHarness, programs } = await import(join(import.meta.dir, "long-chat"));
const longChat = new LongChatHarness();
const { BotScreenHarness } = await import(join(import.meta.dir, "bot-screen"));
const botScreen = new BotScreenHarness();
const { PhoneBrowserHarness } = await import(join(import.meta.dir, "phone-browser"));
const { ScreenHarness } = await import(join(import.meta.dir, "screen"));
const screen = new ScreenHarness();

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const BIN = process.env.MOSS_LINK_BIN ?? join(repo, "native/link/target/release/moss-link");
const BIND = opt("--bind") ?? "127.0.0.1:47811";
const CONTROL_PORT = Number(opt("--control-port") ?? 8790);
const MEMORY = args.includes("--memory");
// `--relay default`: n0's public relays for the sidecar (default none). With a sidecar that has no IP transport (the workflow's
// wrapper sets MOSS_LINK_TEST_NO_IP=1, the link's own switch for tests), every connection goes through a relay: the keep-alive
// timing over a relay (KeepAliveTimingTests).
const RELAY = opt("--relay") ?? "disabled";
const log = (line: string) => process.stderr.write(`[iw-engine] ${line}\n`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-iw-engine-")));
const browser = new PhoneBrowserHarness(root);
// The home inside the user's home folder, as a real install keeps it (`~/.moss`): the folder tree names a phone's files there.
const userHome = join(root, "user");
const home = join(userHome, ".moss");
const project = join(userHome, "project1");
mkdirSync(project, { recursive: true });

/** A tool call's gate as the bots' runtime hands it one (the SDK's `canUseTool`). */
type ToolGate = (tool: string, input: unknown, opts: { signal: AbortSignal; toolUseID: string; agentID?: string }) => Promise<{ behavior: string; message?: string }>;
/** The bots' own `AskUserQuestion` handling (questions.ts, as the daemon wraps each bot session's `canUseTool`), or
 *  undefined before the bots are up. */
type AskTool = (sessionId: string, inner: ToolGate) => ToolGate;

/** A bot's brain for these tests: each turn says `Reply: <the message>` and ends. A message `ask me` makes it call the
 *  real `AskUserQuestion` tool through the bots' own gate, as a model's tool call goes: the engine records the question,
 *  the call returns at once (a bot's question doesn't wait), and the card stays open across turns until the person
 *  answers or skips it, which reaches the bot as their message. */
let asked = 0;
class ReplyDriver {
  readonly canFold = true;
  constructor(private readonly sessionId: string, private readonly askTool: () => AskTool | undefined) {}
  async turn(input: { from?: string; text?: string }, ctl: { record(e: { type: string; [k: string]: unknown }): void; signal: AbortSignal }) {
    await Bun.sleep(150);
    if (ctl.signal.aborted) return { reason: "interrupted" as const };
    if (await longChat.turn(input, { session: this.sessionId, say: (id: string, m: { text: string }) => daemon.mossParts.bots()!.host.say(id, m) })) return { reason: "end_turn" as const, text: "" };
    if (await connectorPage.turn(input, { session: this.sessionId, pages: daemon.mossParts.pages(), say: (id: string, m: { text: string }) => daemon.mossParts.bots()!.host.say(id, m), record: (e) => ctl.record(e) })) return { reason: "end_turn" as const };
    if (await botScreen.turn(input, { session: this.sessionId, screens: daemon.mossParts.botScreens(), signal: ctl.signal, record: (e: { type: string; text: string }) => ctl.record(e) })) return { reason: "end_turn" as const, text: "" };
    if (String(input.text ?? "").trim() === "ask me") {
      asked += 1;
      const notThisTool: ToolGate = async () => ({ behavior: "deny", message: "only the question tool here" });
      const gate = this.askTool()?.(this.sessionId, notThisTool);
      if (gate === undefined) throw new Error("the bots' question tool isn't up");
      const result = await gate("AskUserQuestion", { questions: [{
        question: "Which colour should the new tag have?", header: "Tag colour", multiSelect: false,
        options: [{ label: "Green", description: "Matches the success states" }, { label: "Amber", description: "Stands out" }],
      }] }, { signal: ctl.signal, toolUseID: `iw_ask_${asked}` });
      log(`asked through the tool: ${result.behavior} (${String(result.message ?? "").slice(0, 80)})`);
      const said = "I asked you which colour.";
      ctl.record({ type: "assistant_message", text: said });
      return { reason: "end_turn" as const, text: said };
    }
    const text = `Reply: ${String(input.text ?? "").slice(0, 200)}`;
    ctl.record({ type: "assistant_message", text });
    return { reason: "end_turn" as const, text };
  }
  async interrupt() {}
  async stop() {}
}

const clock = new SystemClock();
/** The app's side of the browser: the engine opens tabs and starts encoders through it; the harness plays the encoder. */
const fakeApp = new FakeApp();
const fakeAgent = () => new FakeAgentBackend({ id: "fake-agent", clock, script: Array.from({ length: 50 }, () => [{ say: "Coding reply" }, { end: "end_turn" }]) });

type Daemon = Awaited<ReturnType<typeof startDaemon>>;
let daemon: Daemon;
const net = MEMORY ? new MemoryNetwork() : undefined;
// The engine's own secrets (its device key among them) in memory, as a test daemon keeps them, but ONE store for the
// harness's whole life: an engine restarted on this home is the same device, with the same link key.
const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });

const loads: { kill(): void }[] = [];
async function boot(): Promise<void> {
  daemon = await startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
    // The runner stands still for seconds at a time while a simulator or an emulator starts, and this harness with it: a real engine's 15 s would end
    // it, with nobody here to start it again. (That limit is held by packages/core/test/ipc/moss-connections.test.ts; an answer later than it is said.)
    heartbeatTimeoutMs: 60_000,
    links: {
      ...(net ? { wire: (k: { publicKey: Uint8Array }) => net.endpoint(k.publicKey) } : { binary: BIN, sidecar: { relay: RELAY, n0Lookup: false, bind: BIND } }),
      handshake: null, publicTime: null,
      mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: opt("--name") ?? "Studio", os: "linux" },
    },
    parts: {
      // Its screen: the runner's own where that is wanted (`screen.ts`), else the core's stand-in for the helper, and nothing of this machine's is seen or touched.
      screen: { helper: { spawn: botScreen.helper.spawn } },
      ...(await screen.part()),
      userHome,
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: character.plugins }), pillTargets: character.host, drivers: ({ side, node, phones, attachments }: { side: () => { questions: { canUseTool: AskTool } } | undefined; node?: { tree: unknown }; phones?: unknown; attachments: unknown }) => (phoneFolder.use({ node, phones }), browser.use({ phones, attachments }),
          (ctx: { sessionId: string }) => new ReplyDriver(ctx.sessionId, () => side()?.questions.canUseTool.bind(side()!.questions))), defaultModel: () => ({ model: "winter-test/calls" }),
        // The composer's model list (a test daemon's bots carry none by default, and without it the engine serves no
        // `session.composerOffers`): none listed, so the composer offers what the doors give (pictures, files).
        composerModels: async () => ({ models: [] }) },
      agents: { defaultModel: () => "winter-test/calls", backends: () => [fakeAgent(), /* chats are with MOSS's own agent */ chatAgent({ home, clock })] },
      // A tab a bot has open is watchable from a paired phone: the engine's own browser over the fake app port, and this
      // harness's app connection as the program that runs the pages (it sends the encoder's chunks).
      browser: { app: () => fakeApp, pagesOwnerIs: () => true, attachSocketPaths: [browser.socket] },
    },
  });
  await daemon.mossParts.ready;
  await connectApp();
}

// The engine's own app connection, as the app reaches its socket.
let app: { request(method: string, params?: unknown): Promise<Record<string, unknown>>; close(): void };
const heard: Record<string, unknown>[] = [];
/** The app's answers to `app.ping`: two of them further apart than a real engine waits are said, so a hang isn't taken for a slow runner. */
let answered = 0;
const pinged = (): void => {
  const t = Date.now(), apart = t - answered;
  if (answered !== 0 && apart > 15_000) console.log(`[iw-engine] SLOW PING: ${(apart / 1_000).toFixed(1)} s from one answer to app.ping to the next, until ${new Date(t).toISOString()}; a real engine ends its app after 15 s`);
  answered = t;
};
async function connectApp(): Promise<void> {
  answered = 0;
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  let next = 1;
  // eslint-disable-next-line prefer-const
  let writer: InstanceType<typeof ConnWriter>;
  const socket = await Bun.connect({ unix: daemon.socketPath, socket: {
    data(_s: unknown, chunk: Uint8Array) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        if (m.method === "app.ping") pinged();
        if (typeof m.method === "string" && m.id !== undefined) writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} }));
        else if (typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); } else heard.push(m);
      }
    },
    drain() { writer.onDrain(); },
  } });
  writer = new ConnWriter(socket);
  app = {
    request(method: string, params?: unknown) {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
    close() { socket.end(); },
  };
  const hello = await app.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "iw-harness", features: [] });
  if (hello.error !== undefined) throw new Error(`hello: ${JSON.stringify(hello.error)}`);
  await ok("events.subscribe", { areas: ["devices"] });
}

const ok = async <T>(method: string, params?: unknown): Promise<T> => {
  const r = await app.request(method, params);
  if (r.error !== undefined) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result as T;
};
const until = async (what: string, f: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
};
const broker = () => daemon.mossParts.broker()!;
const answerHere = async (card: string, option: "approve" | "deny"): Promise<void> => {
  await until("the card", () => broker().cards().some((c: { id: string }) => c.id === card));
  const c = broker().cards().find((x: { id: string }) => x.id === card)!;
  const r = await broker().answer(c.id, { optionId: option, hash: c.hash, proof: { via: "sealed-frame", frame: broker().frameChannel(c.id)!, input: "click", at: Date.now() } }, { role: "app" });
  if (r !== "accepted") throw new Error(`the card answer was ${r}`);
};
/** The words the engine shows its person, read where the person reads them: on the add card (as phone-core's harness). */
const ADD_WORDS = /four words are the same[^:]*: ([a-z-]+) ([a-z-]+) ([a-z-]+) ([a-z-]+)/;
const readAddCards = new Set<string>();
const wordsNow = (): string[] | undefined => {
  for (const c of broker()?.cards() ?? []) {
    const m = ADD_WORDS.exec(JSON.stringify(c.fields));
    if (!m || readAddCards.has(c.id)) continue;
    readAddCards.add(c.id);
    return [m[1]!, m[2]!, m[3]!, m[4]!];
  }
  return undefined;
};

const decisions = new Map<string, Promise<unknown>>();
let halted = false;
let laptop: Awaited<ReturnType<typeof startLaptop>> | undefined;
async function run(cmd: Record<string, unknown>): Promise<unknown> {
  switch (cmd.cmd) {
    case "begin": {
      const v = await ok<{ pairingId: string; qr: string }>("device.pair.begin", {});
      return { pairingId: v.pairingId, qr: v.qr };
    }
    case "words": {
      let words: string[] | undefined;
      await until("the engine showing the words", () => (words = wordsNow()) !== undefined);
      return words;
    }
    case "confirm": {
      const r = await app.request("device.pair.confirm", { pairingId: cmd.pairingId, words: cmd.words });
      if (r.error !== undefined) return { refused: (r.error as { message?: string }).message ?? "refused" };
      const res = r.result as { applied: boolean; card?: string };
      if (!res.applied && res.card) await answerHere(res.card, "approve");
      return { card: res.card ?? null };
    }
    case "join":
      // This environment's person pairs it with another by the code that one shows.
      return ok("device.pair.join", { code: cmd.qr });
    case "waitDevices":
      await until("the other devices", async () => (await ok<{ devices: unknown[] }>("device.list", {})).devices.length >= Number(cmd.count), 60_000);
      return true;
    case "laptop":
      // A second environment of the person's, paired with this one.
      laptop ??= await startLaptop({ port: CONTROL_PORT + 10, log, begin: () => ok("device.pair.begin", {}), confirm: async (pairingId: string) => run({ cmd: "confirm", pairingId, words: await run({ cmd: "words" }) }) });
      return true;
    case "onLaptop":
      // One of these commands (`run`) at that environment.
      if (laptop === undefined) throw new Error("no Laptop yet");
      return laptop.ask({ ...cmd, id: 1, cmd: cmd.run });
    case "waitDevice":
      await until("the phone in the device list", async () => (await ok<{ devices: { id: string }[] }>("device.list", {})).devices.some((d) => d.id === cmd.device), 20_000);
      return true;
    case "devices":
      return ok("device.list", {});
    case "phones": {
      // The phones the engine knows (not revoked), by id.
      const d = await ok<{ devices: { id: string; kind?: string; isThis: boolean }[] }>("device.list", {});
      return d.devices.filter((x) => !x.isThis && x.kind === "phone").map((x) => x.id);
    }
    case "screenShow":
      return screen.show();
    case "screenStill":
      return screen.still(cmd.on === true);
    case "screenNow":
      return await screen.now();
    case "screenCame":
      return screen.take();
    case "phoneBrowser":
      return browser.run(String(cmd.step), String(cmd.session), broker(), answerHere, ok);
    case "browserPicture": {
      const { name, png } = cmd;
      if (typeof name !== "string" || !/^iphone-browser-(dark|light)\.png$/.test(name) ||
          typeof png !== "string" || !/^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png) || png.length > 2_000_000) {
        throw new Error("Expected the browser sheet's PNG");
      }
      const data = Buffer.from(png, "base64");
      console.log(`@@BEGIN after ${name} ${data.length} ${new Bun.CryptoHasher("sha256").update(data).digest("hex")}`);
      for (let i = 0; i < png.length; i += 76) console.log("@@D " + png.slice(i, i + 76));
      console.log("@@END " + name);
      return true;
    }
    case "folderWrite":
      return phoneFolder.write(String(cmd.path), String(cmd.text));
    case "folderRead":
      return phoneFolder.read(String(cmd.path));
    case "folderNames":
      return phoneFolder.names();
    case "makeBot": {
      const bots = await ok<{ bots: { id: string; name: string; mainSession: string }[] }>("bot.list", {});
      const have = bots.bots.find((b) => b.name === cmd.name);
      if (have) return have;
      const made = await ok<{ bot: { id: string; name: string; mainSession: string } }>("bot.create", { name: cmd.name });
      return made.bot;
    }
    case "makeRoutine": {
      // A routine of the bot, as the bot writes one: its file; the engine reads it.
      const file = routineFilePath(home, cmd.bot as string, "brief");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '---\nid: r_phone001\nname: Brief\nlevel: ask\ntriggers:\n  - schedule: "0 9 * * 1-5"\n---\nWrite five lines.\n');
      await until("the routine in the list", async () => (await ok<{ routines: { id: string }[] }>("routine.list", { bot: cmd.bot })).routines.some((r) => r.id === "r_phone001"), 70_000);
      return true;
    }
    case "routineFile":
      return readFileSync(routineFilePath(home, cmd.bot as string, "brief"), "utf8");
    case "startCoding": {
      // A coding session on the fake agent, in a folder of this computer's home, as the desktop's start makes one.
      const r = await ok<{ session: string }>("agent.start", { backend: "fake-agent", computer: "Studio", root: (cmd.root as string) ?? "home/Studio/project1" });
      return r;
    }
    case "sessions":
      return ok("session.list", {});
    case "appSend":
      // The computer's person sends in a session (to try the fake brains without a phone).
      return ok("session.send", { id: cmd.session, message: { text: cmd.text, clientMessageId: `app-${Date.now()}` } });
    case "worksOnScreen":
      // From here on this bot works on the screen when it is told to (`bot-screen.ts`).
      botScreen.of(String(cmd.session), typeof cmd.bot === "string" ? cmd.bot : undefined);
      return true;
    case "screenDone":
      // What it does there is done, and its turn ends.
      botScreen.finish();
      return true;
    case "screenActs":
      // How often it acted there, how often it was refused, and when its first picture was there (ms).
      return botScreen.acts();
    // The simulator's own light or dark, from this Mac: what the test sets from inside it doesn't reach the app.
    case "appearance": {
      const set = Bun.spawn(["xcrun", "simctl", "ui", process.env.SIM || "booted", "appearance", cmd.dark === true ? "dark" : "light"], { stdout: "ignore", stderr: "ignore" });
      if (await set.exited !== 0) throw new Error("the simulator didn't change its appearance");
      return true;
    }
    // The simulator's Reduce Motion, as its Settings write it: an app started after it has it.
    case "lessMotion": {
      const set = Bun.spawn(["xcrun", "simctl", "spawn", process.env.SIM || "booted", "defaults", "write", "com.apple.Accessibility", "ReduceMotionEnabled", "-bool", cmd.on === true ? "true" : "false"], { stdout: "ignore", stderr: "ignore" });
      if (await set.exited !== 0) throw new Error("the simulator didn't take less motion");
      return true;
    }
    // The app, started from this Mac with these launch arguments (it is ended first): XCTest's own start takes some seconds more, for ways to look at the screen.
    case "openApp": {
      const sim = process.env.SIM || "booted", app = "com.waifucave.moss.ios", run = (...args: string[]) => Bun.spawn(["xcrun", "simctl", ...args], { stdout: "ignore", stderr: "ignore" }).exited;
      await run("terminate", sim, app);
      if (await run("launch", sim, app, ...(cmd.args as string[])) !== 0) throw new Error("the simulator didn't start the app");
      return true;
    }
    case "longChat":
      return longChat.make(ok, String(cmd.name), Number(cmd.messages));
    case "load":
      for (const p of loads.splice(0)) p.kill();
      for (let i = 0; i < Number(cmd.n); i++) loads.push(Bun.spawn(["sh", "-c", "while :; do :; done"]));
      return true;
    case "programs":
      return programs();
    case "giveCharacter":
      return character.give(String(cmd.bot), cmd.figure as string | undefined);
    case "pageTold":
      // How often a connector's page told a bot something (`connector-page.ts`).
      return connectorPage.told();
    case "history":
      return ok("session.history", { id: cmd.session, limit: 50 });
    case "openTab": {
      // A tab a bot (`bot`) or a coding session (`session`) has open on this computer, as the app opens one.
      const owner = typeof cmd.bot === "string" ? { kind: "bot", bot: cmd.bot } : { kind: "session", session: cmd.session };
      const r = await ok<{ tab: { id: string } }>("browser.open", { owner, url: "https://example.com/" });
      return { id: r.tab.id };
    }
    case "feedTab": {
      // The encoder's part: once the engine has asked the app to stream the tab, the app's chunks (a JPEG stream: a config,
      // then `count` keyframes from number `from`), sent as the program that runs the pages sends them.
      const asked = () => fakeApp.commands.filter((c: { id: string; command: { kind: string; on?: boolean } }) => c.id === cmd.tab && c.command.kind === "stream" && c.command.on === true);
      await until("the engine asking the app to stream the tab", () => asked().length > 0);
      const stream = (asked().at(-1)!.command as unknown as { stream: string }).stream;
      if (cmd.config !== false) await ok("browser.stream.data", { stream, chunk: { kind: "config", codec: "jpeg", width: 640, height: 400, codecString: "jpeg" } });
      for (let i = Number(cmd.from); i < Number(cmd.from) + Number(cmd.count); i++) {
        await ok("browser.stream.data", { stream, chunk: { kind: "frame", key: true, timestamp: i * 1000, data: Buffer.from([0xff, 0xd8, i, 0xff, 0xd9]).toString("base64") } });
      }
      return { stream };
    }
    case "tabStreams":
      // What the engine told the app about streaming this tab: "on" and "off", in order.
      return fakeApp.commands.filter((c: { id: string; command: { kind: string } }) => c.id === cmd.tab && c.command.kind === "stream").map((c: { command: { on?: boolean } }) => (c.command.on ? "on" : "off"));
    case "raiseCard": {
      // A change card: always a card, whatever the level. `bot` or `session` says whose it is (which app shows it).
      let shown: (id: string) => void = () => {};
      const id = new Promise<string>((r) => { shown = r; });
      const decision = broker().request(
        {
          kind: "change", change: "computer-level", effect: "other", origin: "user", computers: [],
          ...(typeof cmd.bot === "string" ? { bot: cmd.bot } : {}), ...(typeof cmd.session === "string" ? { session: cmd.session } : {}),
          // A card with more than its title when asked (`rich`): every kind of sealed value, a nine-item list, a long text.
          fields: {
            title: { type: "text", text: (cmd.title as string) ?? "Phone test card" },
            ...(cmd.rich === true ? {
              what: { type: "text", text: "Change nine files in the project?" },
              command: { type: "code", code: "write notes/*.md", language: "sh" },
              reason: { type: "text", text: "Tidying the notes folder so every file has a heading. ".repeat(14) },
              source: { type: "code", code: "alpha" },
              host: { type: "code", code: "example.org" },
              paths: { type: "list", items: ["notes/a.md", "notes/b.md", "notes/c.md", "notes/d.md", "notes/e.md", "notes/f.md", "notes/g.md", "notes/h.md", "~/.ssh/authorized_keys"] },
              detail: { type: "rows", rows: [{ label: "Files", value: "9" }, { label: "Size", value: "12 KB" }] },
            } : {}),
            // Fields and shapes no phone has heard of (`invented`), with an answer of a kind of its own.
            ...(cmd.invented === true ? { spot: { type: "place", name: "The meadow", seats: { adults: 4 } }, menu: ["Focaccia", "Peaches"], rain: false } : {}),
          },
          ...(cmd.invented === true ? { options: [{ id: "book", kind: "approve", label: "Book it" }, { id: "later", kind: "postpone", label: "Ask me on Friday" }, { id: "no", kind: "deny", label: "Not now" }] } : {}),
        } as never,
        { onCard: (c: string) => shown(c) },
      );
      const cardId = await id;
      decisions.set(cardId, decision);
      return { cardId };
    }
    case "decision":
      return decisions.get(cmd.cardId as string);
    case "pendingCards":
      return broker().cards().map((c: { id: string }) => c.id);
    case "halt": {
      // The engine stops (the phone loses its link and dials with backoff) until `resume` starts it again on the same home.
      if (halted) return { halted: true };
      app.close();
      await daemon.stop();
      decisions.clear();
      halted = true;
      return { halted: true };
    }
    case "resume": {
      if (!halted) return { resumed: false };
      await boot();
      halted = false;
      // Over a relay the engine's endpoint takes a moment to reach its relay after it starts: the timing begins after that.
      if (RELAY !== "disabled") await Bun.sleep(3_000);
      return { resumed: true };
    }
    case "restart": {
      // The whole engine stops and starts again on the same home: the same link key, the same bound address.
      app.close();
      await daemon.stop();
      decisions.clear();
      await boot();
      return { restarted: true };
    }
    case "revoke": {
      const r = await ok<{ applied: boolean; card?: string }>("device.revoke", { id: cmd.device });
      if (!r.applied && r.card) await answerHere(r.card, "approve");
      await until("the device gone", async () => !(await ok<{ devices: { id: string }[] }>("device.list", {})).devices.some((d) => d.id === cmd.device));
      return true;
    }
    default:
      throw new Error(`unknown command ${String(cmd.cmd)}`);
  }
}

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await laptop?.stop();
  connectorPage.stop();
  screen.stop();
  try { app.close(); await daemon.stop(); } finally { rmSync(root, { recursive: true, force: true }); }
}
process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
process.on("SIGINT", () => void stop().then(() => process.exit(0)));

if (args.includes("--plugins")) {
  const { buildDevBundledPlugins } = await import(join(core, "src/registry/bundled-stage"));
  await buildDevBundledPlugins({ sources: join(repo, "plugins"), ids: ["moss"], mossHome: home });
}
// (`--character`: a bot can be given the repository's figure, as in an installed MOSS.)
if (args.includes("--character")) await character.build(join(root, "character"));
await boot();

// The control port: loopback only.
Bun.listen({
  hostname: "127.0.0.1", port: CONTROL_PORT,
  socket: {
    data(s, chunk) {
      const buf = ((s.data as { buf?: string } | undefined)?.buf ?? "") + new TextDecoder().decode(chunk);
      const lines = buf.split("\n");
      s.data = { buf: lines.pop() ?? "" };
      for (const line of lines) {
        if (line.trim() === "") continue;
        let cmd: Record<string, unknown>;
        try { cmd = JSON.parse(line); } catch { continue; }
        // The command's name and outcome only: never a QR or a word.
        run(cmd).then(
          (result) => { log(`${String(cmd.cmd)} ok`); s.write(`${JSON.stringify({ id: cmd.id, ok: true, result: result ?? null })}\n`); },
          (err: unknown) => { log(`${String(cmd.cmd)} failed: ${err instanceof Error ? err.message : String(err)}`); s.write(`${JSON.stringify({ id: cmd.id, ok: false, error: err instanceof Error ? err.message : String(err) })}\n`); },
        );
      }
    },
  },
});
log(`engine ready; control on 127.0.0.1:${CONTROL_PORT}${MEMORY ? " (memory wire)" : ` sidecar ${BIND}`}`);
