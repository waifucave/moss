// The engine the Android apps' instrumented proof pairs with (.github/workflows/android-engine.yml): `startDaemon` from
// source on a temp home of its own, the real link sidecar (`moss-link`) on a FIXED loopback port (so the phone finds it
// again after the engine restarts: it dials only the QR's hints, with no relay), and the throwaway secrets file of the core
// tests. It plays the computer's person through its own app connection, and answers the emulator on a loopback control
// port (the emulator reaches the runner's loopback at 10.0.2.2).
//
// "The fake provider": the embedded runtime that runs a real model turn is macOS-only, so every bot's conversation and
// the coding session run on a scripted driver that answers each message with "Echo: <text>" (no model, no network).
//
// Run from the repo root: bun --preload ./packages/core/test/preload.ts apps/android/engine/e2e/engine.ts
//   MOSS_LINK_BIN   the built sidecar (default native/link/target/release/moss-link)
//   --link-port N   the sidecar's fixed port (default 47123); --control-port N the control port (default 8790)
//   --relay default n0's public relays for the sidecar (default: none). With a sidecar that has no IP transport (the workflow's
//                   wrapper sets MOSS_LINK_TEST_NO_IP=1, the link's own switch for tests), every connection goes through a relay.
//
// Control (GET, plain JSON answers; the QR goes only to the emulator that asked, never to a log):
//   /pair                        begin a pairing; answers {pairingId, qr}. In the background the engine's person confirms
//                                the four words the add card shows and approves the card (`hold=1`: they never answer it).
//   /adds                        how many add cards wait for an answer {waiting}
//   /words?pairing=ID            the four words the engine's person read, once shown ("w1 w2 w3 w4")
//   /bot                         the test bot {id, mainSession}   /coding  the test coding session {id}
//   /agentcoding                 a coding session run by the engine's agent manager (a scripted agent): {id}; it has its own approval level
//   /setlevel?session=ID&level=L[&confirmed=1]   the engine's person sets that session's approval level (session.setLevel): {ok, applies}
//   /card?bot=ID | ?session=ID   raise a card for that bot or session: {cardId}
//   /decision?card=ID            the card's outcome once answered: {decision}
//   /restart                     stop the engine and start it again on the same home
//   /halt, /resume               stop the engine (the phone loses its link and dials with backoff), and start it again on the same
//                                home (answers once it is up): the keep-alive timing (KeepAliveTimingTest)
//   /phones                      the phones the engine has paired: [{id, app}]
//   /late?what=card|bot&ms=N     the next card answer or bot made is done at once and answered N ms late
//   /folder/write?path&text  /folder/read?path  /folder/names   the phone's MOSS folder, as this engine reaches it
//   /page/told                   how often a connector's page told a bot something (`connector-page.ts`; "show me the page" has the bot send one)
//   /screen/show, /screen/came   the card on this runner's screen (where it is), and what came to it since the last time (`screen.ts`)
//   /screen/work?of=bot|coding   the test bot or the coding session is told to work on the screen, and does until /screen/done (`bot-screen.ts`): {id}; /screen/acts: how often it acted and was refused, and whether the person has the screen from it
//   /laptop                      a second environment of the person's, Laptop, started and paired with this one
//   /counts                      the person's messages in the test bot's and coding session, the sessions, the bots
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "../../../..");
const core = join(repo, "packages/core");
const { startDaemon } = await import(join(core, "src/daemon"));
const { SessionProposals } = await import(join(core, "src/sessions/proposals"));
const { buildDevBundledPlugins } = await import(join(core, "src/registry/bundled-stage"));
const { FileSecretStore } = await import(join(core, "src/auth/secret-store"));
const { MossSecretStore, KeychainValues, memoryVault } = await import(join(core, "src/secrets/moss-secret-store"));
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
const { catalogPointDecl } = await import(join(repo, "packages/plugin-sdk/src/catalogs/index"));
const { decode, encode } = await import(join(core, "src/links/codec"));
const { MOSS_PROTOCOL_VERSION, ConnWriter, encodeLine, LineDecoder, METHODS } = await import(Bun.resolveSync("@waifucave/moss-protocol", core));

const { startLaptop } = await import(join(repo, "apps/ios/EngineTests/harness/laptop"));
const { chatAgent } = await import(join(repo, "apps/ios/EngineTests/harness/chat-agent"));
const { PhoneFolderHarness } = await import(join(repo, "apps/ios/EngineTests/harness/phone-folder"));
const phoneFolder = new PhoneFolderHarness();
const { ConnectorPageHarness } = await import(join(repo, "apps/ios/EngineTests/harness/connector-page"));
const connectorPage = new ConnectorPageHarness();
const { CharacterHarness } = await import(join(repo, "apps/ios/EngineTests/harness/character"));
const character = new CharacterHarness();
const { LongChatHarness } = await import(join(repo, "apps/ios/EngineTests/harness/long-chat"));
const longChat = new LongChatHarness();
const { BotScreenHarness, WORK } = await import(join(repo, "apps/ios/EngineTests/harness/bot-screen"));
const botScreen = new BotScreenHarness();
const { PhoneBrowserHarness } = await import(join(repo, "apps/ios/EngineTests/harness/phone-browser"));
const { ScreenHarness } = await import(join(repo, "apps/ios/EngineTests/harness/screen"));
const screen = new ScreenHarness();
/** Who was told last to work on the screen. */
let works: { id: string; bot?: string } | undefined;

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const BIN = process.env.MOSS_LINK_BIN ?? join(repo, "native/link/target/release/moss-link");
const LINK_PORT = Number(opt("--link-port") ?? 47123);
const CONTROL_PORT = Number(opt("--control-port") ?? 8790);
const ADVERTISE = "10.0.2.2";
const RELAY = opt("--relay") ?? "disabled";
// A late answer (`/late`): the next card answer or bot made is done at once, then answered only after `ms`, so the call
// times out on the phone though the computer took it, and the phone must read the computer back before it tries again.
// The link stays live meanwhile: only that one call's answer waits. Armed once; a restart drops it.
const late: { card?: number; bot?: number } = {};
function armLate(): void {
  const b = broker() as unknown as { answer: (...a: unknown[]) => Promise<unknown>; __late?: true };
  if (!b.__late) {
    const answer = b.answer.bind(b);
    b.answer = async (...a: unknown[]) => {
      const r = await answer(...a);
      const ms = late.card; delete late.card;
      if (ms !== undefined) { log(`card answer taken; answering it in ${ms} ms`); await Bun.sleep(ms); }
      return r;
    };
    b.__late = true;
  }
  const bots = daemon.mossParts.bots()!.bots as { createBot: (...a: unknown[]) => Promise<unknown>; __late?: true };
  if (!bots.__late) {
    const create = bots.createBot.bind(bots);
    bots.createBot = async (...a: unknown[]) => {
      const r = await create(...a);
      const ms = late.bot; delete late.bot;
      if (ms !== undefined) { log(`bot made; answering in ${ms} ms`); await Bun.sleep(ms); }
      return r;
    };
    bots.__late = true;
  }
}
const log = (line: string) => process.stderr.write(`[engine] ${line}\n`);

const root = realpathSync(mkdtempSync(join(tmpdir(), "moss-aw-engine-")));
const browser = new PhoneBrowserHarness(root);
// The MOSS home inside the user's home, as an install keeps it (`~/.moss`): the folder tree names a conversation's files
// from the user's home, so a file a phone sends has a place it can be named.
const userHome = join(root, "user");
const home = join(userHome, ".moss");
mkdirSync(join(userHome, "project1"), { recursive: true });
// The engine's own secrets (its device key among them) in memory, as a test daemon keeps them, but ONE store for this
// harness's whole life: the engine restarted on this home is the same device, with the same link key.
const contractSecrets = new MossSecretStore({ home, values: new KeychainValues(memoryVault()), status: { backend: "memory", plaintext: false, state: "unlocked" } });

type Ctl = { record(e: { type: string; [k: string]: unknown }): void; signal: AbortSignal };
/** The scripted "provider": each message is answered with "Echo: <its text>", after a short think. */
class EchoDriver {
  readonly canFold = false;
  /** `bot`: the bot's conversation it answers in; the coding session's has none. */
  constructor(private readonly bot?: string, private readonly reports = false, private failOnce = false) {}
  async turn(input: { from?: string; text?: string }, ctl: Ctl) {
    await Bun.sleep(300);
    if (ctl.signal.aborted) return { reason: "interrupted" as const };
    if (this.failOnce) {
      this.failOnce = false;
      return { reason: "failed" as const, failure: "error" as const };
    }
    if (this.bot !== undefined && await longChat.turn(input, { session: this.bot, say: (id: string, m: { text: string }) => daemon.mossParts.bots()!.host.say(id, m) })) return { reason: "end_turn" as const };
    if (this.bot !== undefined && await connectorPage.turn(input, { session: this.bot, pages: daemon.mossParts.pages(), say: (id: string, m: { text: string }) => daemon.mossParts.bots()!.host.say(id, m), record: (e) => ctl.record(e) })) return { reason: "end_turn" as const };
    const session = this.bot ?? testCoding;
    if (session !== undefined && await botScreen.turn(input, { session, screens: daemon.mossParts.botScreens(), signal: ctl.signal, record: (e: { type: string; text: string }) => ctl.record(e) })) return { reason: "end_turn" as const };
    if (this.reports && testCoding) {
      const host = daemon.mossParts.bots()!.host;
      ctl.record({ type: "compaction", phase: "ended", reason: "user", outcome: "compacted" });
      host.retrying(testCoding, { attempt: 3, maxRetries: 8, retryDelayMs: 1200, status: null, message: "network" });
      host.taskStarted(testCoding, "baskets", { title: "Weigh the baskets", kind: "command" });
      host.taskEnded(testCoding, "baskets", true);
      host.compacted(testCoding, 317_842);
      log("Sent the Code transcript events before the answer");
    }
    ctl.record({ type: "assistant_message", threadId: "main", text: `Echo: ${input.text ?? ""}` });
    return { reason: "end_turn" as const };
  }
  async interrupt() {}
  async stop() {}
  async setModel() {}
}

type App = { request(method: string, params?: unknown): Promise<Record<string, unknown>>; close(): void };
let daemon: any;
let app: App;

/** The app's answers to `app.ping`: two of them further apart than a real engine waits are said, so a hang isn't taken for a slow runner. */
let answered = 0;
const pinged = (): void => {
  const t = Date.now(), apart = t - answered;
  if (answered !== 0 && apart > 15_000) console.log(`[engine] SLOW PING: ${(apart / 1_000).toFixed(1)} s from one answer to app.ping to the next, until ${new Date(t).toISOString()}; a real engine ends its app after 15 s`);
  answered = t;
};
async function connectApp(): Promise<App> {
  answered = 0;
  const decoder = new LineDecoder();
  const pending = new Map<number, (m: Record<string, unknown>) => void>();
  let next = 1;
  const socket = await Bun.connect({ unix: daemon.socketPath, socket: {
    data(_s: unknown, chunk: Uint8Array) {
      for (const l of decoder.push(chunk)) {
        const m = JSON.parse(l) as Record<string, unknown>;
        // The engine's own requests to its app (`app.ping`): answered, or it takes the app for gone.
        if (m.method === "app.ping") pinged();
        if (typeof m.method === "string" && m.id !== undefined) writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} }));
        else if (typeof m.id === "number") { pending.get(m.id)?.(m); pending.delete(m.id); }
      }
    },
    drain() { writer.onDrain(); },
  } });
  const writer = new ConnWriter(socket);
  const conn: App = {
    request(method, params) {
      const id = next++;
      writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
      return new Promise((r) => pending.set(id, r));
    },
    close() { socket.end(); },
  };
  const hello = await conn.request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "android-e2e-engine", features: [] });
  if (hello.error !== undefined) throw new Error(`hello: ${JSON.stringify(hello.error)}`);
  return conn;
}

const fakeAgent = () => new FakeAgentBackend({ id: "fake-agent", clock: new SystemClock(), script: Array.from({ length: 50 }, () => [{ say: "Coding reply" }, { end: "end_turn" }]) });

async function boot(): Promise<void> {
  daemon = await startDaemon({
    home, secrets: new FileSecretStore(join(home, "secrets.json")), contractSecrets, agentProvider: null, appPeer: "none",
    // The runner stands still for seconds at a time while a simulator or an emulator starts, and this harness with it: a real engine's 15 s would end
    // it, with nobody here to start it again. (That limit is held by packages/core/test/ipc/moss-connections.test.ts; an answer later than it is said.)
    heartbeatTimeoutMs: 60_000,
    links: {
      binary: BIN, sidecar: { relay: RELAY, n0Lookup: false, bind: `127.0.0.1:${LINK_PORT}` }, handshake: null, publicTime: null,
      mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio", os: "linux" },
    },
    parts: {
      ...(await screen.part()),
      userHome,
      node: { terminals: { launch: () => ({ cmd: ["/bin/cat"], env: {} }) } },
      browser: { attachSocketPaths: [browser.socket] },
      bots: { registry: new FakePluginRegistry({ catalog: catalogPointDecl, plugins: character.plugins }), pillTargets: character.host, drivers: (parts: { node?: { tree: unknown }; phones?: unknown }) => (phoneFolder.use(parts), browser.use(parts), (ctx: { sessionId: string }) => new EchoDriver(ctx.sessionId)), defaultModel: () => ({ model: "winter-test/calls" }),
        // The composer's door for a phone (`session.composerOffers`), as the daemon wires it by default: no model plugins
        // here, so no Model row; pictures and files as the engine's own rules decide.
        composerModels: async () => ({ models: [] }) },
      // A scripted agent backend for the sessions `/agentcoding` starts (the engine's own agent manager runs them, so a session has
      // its own approval level and `session.setLevel` is the real door); the bots and `/coding` keep the echo driver.
      agents: { defaultModel: () => "winter-test/calls", backends: () => [fakeAgent(), /* chats are with MOSS's own agent */ chatAgent({ home, clock: new SystemClock() })] },
    },
  });
  await daemon.mossParts.ready;
  app = await connectApp();
}

const ok = async <T>(method: string, params?: unknown): Promise<T> => {
  const r = await app.request(method, params);
  if (r.error !== undefined) throw new Error(`${method}: ${JSON.stringify(r.error)}`);
  return r.result as T;
};
const until = async (what: string, f: () => boolean | Promise<boolean>, ms = 60_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(50);
  }
};
const broker = () => daemon.mossParts.broker()!;
const answerHere = async (card: string, option: "approve" | "deny"): Promise<void> => {
  await until("the card", () => broker().cards().some((c: { id: string }) => c.id === card));
  const c = broker().cards().find((x: { id: string }) => x.id === card)!;
  const r = await broker().answer(c.id, { optionId: option, hash: c.hash, proof: { via: "sealed-frame", frame: broker().frameChannel(c.id)!, input: "click", at: Date.now() } }, { role: "app" });
  if (r !== "accepted") throw new Error(`the card answer was ${r}`);
};
// The words the engine's person reads, on the add card it raises at the words step. One pairing at a time.
const ADD_WORDS = /four words are the same[^:]*: ([a-z-]+) ([a-z-]+) ([a-z-]+) ([a-z-]+)/;
const readAddCards = new Set<string>();
const newWords = (): string[] | undefined => {
  for (const c of broker()?.cards() ?? []) {
    if (readAddCards.has(c.id) || !ADD_WORDS.test(JSON.stringify(c.fields))) continue;
    readAddCards.add(c.id);
    const m = ADD_WORDS.exec(JSON.stringify(c.fields))!;
    return [m[1]!, m[2]!, m[3]!, m[4]!];
  }
  return undefined;
};
const advertise = (qr: string): string => {
  // The engine's own prefix, up to the last colon (the encoded part is base64url, which has none).
  const prefix = qr.slice(0, qr.lastIndexOf(":") + 1);
  const v = decode(Buffer.from(qr.slice(prefix.length), "base64url")) as unknown[];
  const port = (a: string) => a.slice(a.lastIndexOf(":") + 1);
  const all = [...(v[4] as string[]), ...(v[5] as string[])];
  v[4] = [];
  v[5] = [...new Set(all.map((a) => `${ADVERTISE}:${port(a)}`))];
  return prefix + Buffer.from(encode(v)).toString("base64url");
};

const words = new Map<string, string[]>();
const decisions = new Map<string, Promise<unknown>>();
let testBot: { id: string; mainSession: string } | undefined;
let testCoding: string | undefined;

async function pair(hold: boolean): Promise<{ pairingId: string; qr: string }> {
  const v = await ok<{ pairingId: string; qr: string }>("device.pair.begin", { ttlMs: 10 * 60_000 });
  if (hold) return { pairingId: v.pairingId, qr: advertise(v.qr) };
  void (async () => {
    let w: string[] | undefined;
    await until("the phone's words", () => (w = newWords()) !== undefined, 10 * 60_000);
    words.set(v.pairingId, w!);
    log(`pairing ${v.pairingId}: words shown; confirming`);
    const r = await app.request("device.pair.confirm", { pairingId: v.pairingId, words: w });
    if (r.error !== undefined) return log(`confirm refused: ${JSON.stringify(r.error)}`);
    const res = r.result as { applied: boolean; card?: string };
    if (!res.applied && res.card) await answerHere(res.card, "approve");
    log(`pairing ${v.pairingId}: confirmed and approved`);
  })().catch((e) => log(`pairing ${v.pairingId} failed: ${(e as Error).message}`));
  return { pairingId: v.pairingId, qr: advertise(v.qr) };
}

async function bot(): Promise<{ id: string; mainSession: string }> {
  if (testBot) return testBot;
  const r = await ok<{ bot: { id: string; mainSession: string } }>("bot.create", { name: "Echo" });
  testBot = { id: r.bot.id, mainSession: r.bot.mainSession };
  log(`bot ${testBot.id} made`);
  return testBot;
}

async function coding(): Promise<string> {
  if (testCoding) return testCoding;
  const side = daemon.mossParts.bots()!;
  const v = side.host.open({ kind: "coding", computer: "Studio", title: "Phone test session", backend: "moss-code", root: "home/Studio/project1" }, new EchoDriver(undefined, args.includes("--transcript-events")));
  testCoding = v.id as string;
  log(`coding session ${testCoding} opened`);
  return testCoding;
}

let testAgentCoding: string | undefined;
async function agentCoding(): Promise<string> {
  if (testAgentCoding) return testAgentCoding;
  const r = await ok<{ session: string }>("agent.start", { backend: "fake-agent", computer: "Studio", root: "home/Studio/project1" });
  testAgentCoding = r.session;
  log(`agent coding session ${testAgentCoding} started`);
  return testAgentCoding;
}

// Seed the open event on the runner. Only the paired client decides, through the daemon's session.answerProposal.
async function propose(id: string, choice: string | null): Promise<{ proposal: string }> {
  const host = daemon.mossParts.bots()!.host;
  const source = host.get(id);
  if (!source || source.kind !== "coding") throw new Error("Missing session for proposal");
  const task = "Check how the folder picker handles keyboard focus.";
  const title = "Review navigation";
  if (choice === "false") {
    // Writers today omit false. Exercise an explicit false in stored history too, without changing the protocol.
    const proposal = crypto.randomUUID();
    host.recordCore(id, { type: "session_proposal", threadId: id, proposal, state: "open", task, title, conversation: false });
    return { proposal };
  }
  const offered = new SessionProposals({ host: () => host, start: async () => { throw new Error("The phone must answer"); } });
  const result = offered.propose(id, { backend: source.backend, computer: source.computer, root: source.root, title,
    ...(choice === "true" ? { copyOf: id } : {}) }, task);
  if (result !== undefined) throw new Error(result.refused);
  return { proposal: offered.of(id).at(-1)!.proposal };
}

async function raiseCard(target: { bot?: string; session?: string }, invented = false): Promise<string> {
  let shown: (id: string) => void = () => {};
  const id = new Promise<string>((r) => { shown = r; });
  const decision = broker().request(
    {
      kind: "change", change: "computer-level", effect: "other", origin: "user", computers: [], ...target,
      // `invented`: fields and shapes no phone has heard of, with an answer of a kind of its own.
      fields: { title: { type: "text", text: "Android test card" }, ...(invented ? { spot: { type: "place", name: "The meadow", seats: { adults: 4 } }, menu: ["Focaccia", "Peaches"], rain: false } : {}) },
      ...(invented ? { options: [{ id: "book", kind: "approve", label: "Book it" }, { id: "later", kind: "postpone", label: "Ask me on Friday" }, { id: "no", kind: "deny", label: "Not now" }] } : {}),
    } as never,
    { onCard: (c: string) => shown(c) },
  );
  const cardId = await id;
  decisions.set(cardId, decision);
  log(`card ${cardId} raised for ${JSON.stringify(target)}`);
  return cardId;
}

let laptop: { stop(): Promise<void> } | undefined;
let halted = false;
async function halt(): Promise<void> {
  if (halted) return;
  log("halting the engine");
  app.close();
  await daemon.stop();
  halted = true;
}

async function restart(): Promise<void> {
  log("restarting the engine");
  await halt();
  await boot();
  halted = false;
  // The coding session's driver was this process's: open it again under its id, so it answers after the restart too.
  if (testCoding) {
    const side = daemon.mossParts.bots()!;
    // The host reloads it from its log with no driver; opening it under its id gives it this one (it refuses when it
    // already has one or has ended, which the log says).
    try {
      side.host.open({ id: testCoding, kind: "coding", computer: "Studio", title: "Phone test session", backend: "moss-code", root: "home/Studio/project1" }, new EchoDriver());
    } catch (e) {
      log(`the coding session wasn't opened again: ${(e as Error).message}`);
      // The engine's agent manager stops a coding session it did not start when the engine comes back (it has no agent record of it): it is
      // reopened as a stopped session is, with this process's driver, once the manager's stop has landed.
      const host = side.host as unknown as { reopenStopped(id: string, driver: unknown): void };
      for (let i = 0; i < 50; i++) {
        try { host.reopenStopped(testCoding, new EchoDriver()); log("the coding session reopened (it had been stopped)"); break; } catch { await Bun.sleep(100); }
      }
    }
  }
  log("restarted");
}

// MOSS's own plugins, as a run from source has them: a phone sets one of its connectors up (GitHub's made-up token).
await buildDevBundledPlugins({ sources: join(repo, "plugins"), ids: ["moss"], mossHome: home });
// (`--character`: a bot can be given the repository's figure, as in an installed MOSS.)
if (args.includes("--character")) await character.build(join(root, "character"));
await boot();
await bot();
await coding();

const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
Bun.serve({
  hostname: "127.0.0.1",
  port: CONTROL_PORT,
  idleTimeout: 255,
  async fetch(req) {
    const u = new URL(req.url);
    try {
      switch (u.pathname) {
        case "/pair": return json(await pair(u.searchParams.get("hold") === "1"));
        case "/adds": return json({ waiting: (broker()?.cards() ?? []).filter((c: { fields: unknown }) => ADD_WORDS.test(JSON.stringify(c.fields))).length });
        case "/words": {
          const id = u.searchParams.get("pairing") ?? "";
          await until("the words", () => words.has(id), 120_000);
          return new Response(words.get(id)!.join(" "));
        }
        case "/bot": return json(await bot());
        case "/coding": return json({ id: await coding() });
        case "/retry-session": {
          const session = daemon.mossParts.bots()!.host.open({
            kind: "coding", computer: "Studio", title: "Retry a turn", backend: "moss-code", root: "home/Studio/project1",
          }, new EchoDriver(undefined, false, true));
          return json({ id: session.id });
        }
        case "/propose": return json(await propose(u.searchParams.get("session")!, u.searchParams.get("conversation")));
        case "/browser": return json(await browser.run(u.searchParams.get("step")!,
          u.searchParams.get("app") === "moss" ? (await bot()).mainSession : await coding(), broker(), answerHere, ok));
        case "/agentcoding": return json({ id: await agentCoding() });
        case "/setlevel": return json(await ok("session.setLevel", { id: u.searchParams.get("session"), level: u.searchParams.get("level"), ...(u.searchParams.get("confirmed") === "1" ? { confirmed: true } : {}) }));
        case "/card": {
          const b = u.searchParams.get("bot");
          const s = u.searchParams.get("session");
          return json({ cardId: await raiseCard(b ? { bot: b } : s ? { session: s } : {}, u.searchParams.get("invented") === "1") });
        }
        case "/decision": {
          const d = decisions.get(u.searchParams.get("card") ?? "");
          if (!d) return new Response("no such card", { status: 404 });
          return json({ decision: await Promise.race([d, Bun.sleep(60_000).then(() => "timeout")]) });
        }
        case "/folder/write": return json(await phoneFolder.write(u.searchParams.get("path")!, u.searchParams.get("text")!));
        case "/folder/read": return json({ text: await phoneFolder.read(u.searchParams.get("path")!) });
        case "/screen/show": return json(await screen.show());
        case "/screen/came": return json({ came: screen.take() });
        case "/longchat": return json(await longChat.make(ok, u.searchParams.get("name")!, Number(u.searchParams.get("messages"))));
        case "/character": return json({ given: character.give(u.searchParams.get("bot")!, u.searchParams.get("figure") ?? undefined) ?? null });
        case "/screen/work": {
          const its: { id: string; bot?: string } = u.searchParams.get("of") === "coding" ? { id: await coding() } : await bot().then((b) => ({ id: b.mainSession, bot: b.id }));
          botScreen.of(its.id, its.bot);
          works = its;
          await ok("session.send", { id: its.id, message: { text: WORK, clientMessageId: `screen-${Date.now()}` } });
          return json({ id: its.id });
        }
        case "/screen/done": botScreen.finish(); return json({ ok: true });
        case "/screen/acts": return json({ ...botScreen.acts(), held: works !== undefined && daemon.mossParts.botScreens().held(works.bot, works.id) });
        case "/page/told": return json({ told: connectorPage.told() });
        case "/folder/names": return json({ names: await phoneFolder.names() });
        case "/laptop":
          laptop ??= await startLaptop({ plugins: true, port: CONTROL_PORT + 10, log, begin: () => ok("device.pair.begin", { ttlMs: 10 * 60_000 }), confirm: async (pairingId: string) => {
            let w: string[] | undefined;
            await until("Laptop's words", () => (w = newWords()) !== undefined);
            const r = await ok<{ applied: boolean; card?: string }>("device.pair.confirm", { pairingId, words: w });
            if (!r.applied && r.card) await answerHere(r.card, "approve");
          } });
          return json({ ok: true });
        case "/restart": await restart(); return json({ ok: true });
        case "/halt": await halt(); return json({ ok: true });
        case "/resume": {
          if (!halted) return json({ ok: true });
          await restart();
          // Over a relay the engine's endpoint takes a moment to reach its relay after it starts: the timing begins after that.
          if (RELAY !== "disabled") await Bun.sleep(3_000);
          return json({ ok: true });
        }
        case "/late": {
          // The next card answer (`what=card`) or bot made (`what=bot`) is answered `ms` late.
          armLate();
          const what = u.searchParams.get("what");
          const ms = Math.min(Number(u.searchParams.get("ms") ?? 0), 60_000);
          if (what === "card") late.card = ms; else if (what === "bot") late.bot = ms;
          else return new Response("what=card or what=bot", { status: 400 });
          return json({ ok: true });
        }
        case "/counts": {
          // What a phone could have changed on this computer: the person's messages in the test bot's conversation and
          // the coding session, the sessions, the bots, and files a phone staged (its uploads' folders).
          const userMessages = async (id: string) => {
            const r = await ok<{ events: { type: string }[] }>("session.history", { id, limit: 500 });
            return r.events.filter((e) => e.type === "user_message").length;
          };
          const b = await bot();
          const c = await coding();
          const sessions = (await ok<{ sessions: unknown[] }>("session.list", {})).sessions.length;
          const bots = (await ok<{ bots: unknown[] }>("bot.list", {})).bots.length;
          return json({ botMessages: await userMessages(b.mainSession), codingMessages: await userMessages(c), sessions, bots });
        }
        case "/phones": {
          const r = await ok<{ devices: { id: string; kind: string; app?: string }[] }>("device.list", {});
          return json(r.devices.filter((d) => d.kind === "phone").map((d) => ({ id: d.id, app: d.app ?? null })));
        }
        default: return new Response("not found", { status: 404 });
      }
    } catch (e) {
      log(`${u.pathname} failed: ${(e as Error).message}`);
      return new Response((e as Error).message, { status: 500 });
    }
  },
});
log(`control ready on ${CONTROL_PORT}; link on ${LINK_PORT}`);

async function stop(): Promise<void> {
  await laptop?.stop();
  connectorPage.stop();
  screen.stop();
  app.close();
  await daemon.stop();
  rmSync(root, { recursive: true, force: true });
}
process.on("SIGTERM", () => void stop().then(() => process.exit(0)));
