// The local model for real, on a GitHub runner (`.github/workflows/local-model.yml`): MOSS's engine from source on a throwaway home with
// nothing set up, the pinned engine and model staged as a build stages them (scripts/local-model.ts), and a person's messages sent as an
// app sends them. What comes back is judged by a plain check, and the times and sizes are printed as one JSON line.
//
//   bun scripts/ci/local-model-e2e.ts <app's resources folder> [--provider]
//
// The model is found as an installed app's is: the folder is laid out as an app is, with `local-model` in its resources, and the home holds the
// record an app leaves of itself. Nothing tells the engine where to look.
//
// `--provider`: the home has a provider and a default model of the person's (a dummy key that no service knows), for the run with no
// network: each turn must be answered by the local model and say so, with their choice left as it was.
// On a runner only: it starts the model. Never on a person's computer.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, homedir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "../../packages/protocol/src/index";
import { engineEndpoint } from "../../packages/protocol/src/rendezvous";
import { writeCredentialMaterial } from "../../packages/core/src/auth/credential-material";
import { FileSecretStore } from "../../packages/core/src/auth/secret-store";
import { startDaemon } from "../../packages/core/src/daemon";
import { MemoryNetwork } from "../../packages/core/src/links/memory-wire";
import { ANTHROPIC_CREDENTIAL_SECRET_NAME } from "../../packages/core/src/runtime-sdk/keychain";
import { USAGE_INERT } from "../../packages/core/src/usage/wiring";
import { folderBytes } from "../local-model";

if (process.env.GITHUB_ACTIONS !== "true") { console.error("local-model-e2e: runs on a GitHub runner only"); process.exit(2); }
const resources = resolve(process.argv[2] ?? "");
const dir = join(resources, "local-model");
const withProvider = process.argv.includes("--provider");
if (!existsSync(join(dir, "local-model.json"))) { console.error(`local-model-e2e: no staged local model at ${dir}`); process.exit(2); }

// A folder named as a person's own is, not a temp folder's row of random letters: a small model copies a path letter by letter.
const root = join(realpathSync(homedir()), withProvider ? "moss-offline" : "moss-fresh");
mkdirSync(root);
const home = join(root, "Studio"), userHome = join(root, "sam");
mkdirSync(home); mkdirSync(join(userHome, "notes"), { recursive: true });
writeFileSync(join(userHome, "notes", "shopping.txt"), "milk\neggs\nbread\ncoffee\n");
process.env.HOME = userHome;
process.env.USERPROFILE = userHome;
mkdirSync(join(home, "apps"));
const app = process.platform === "darwin" ? dirname(dirname(resources)) : dirname(resources);
writeFileSync(join(home, "apps", "moss.json"), JSON.stringify({ record: 1, program: "moss", bundlePath: app, release: "0.124.0", carries: { engine: true, host: false }, seenAt: Date.now() }), { mode: 0o600 });
const secrets = new FileSecretStore(join(root, "secrets.json"));
const OWN = "anthropic/claude-opus-5-5";
if (withProvider) {
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy-key-no-service-knows" });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: OWN } }));
}

/** The engine is let go this soon, not after five minutes, so the proof can come back to a chat after it. */
const IDLE_MS = 4_000;
const net = new MemoryNetwork();
const daemon = await startDaemon({
  home, secrets, appPeer: "none", usage: USAGE_INERT, localModelIdleMs: IDLE_MS,
  links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
  parts: { userHome },
});
await daemon.mossParts.ready;

const decoder = new LineDecoder();
const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
const events: { at: number; event: any }[] = [];
let next = 1;
const socket = await Bun.connect({ unix: await engineEndpoint(daemon.socketPath), socket: {
  data(_s, chunk) {
    for (const l of decoder.push(chunk)) {
      const m = JSON.parse(l);
      if (typeof m.id === "number" && m.method === undefined) { pending.get(m.id)?.(m); pending.delete(m.id); }
      else if (m.method === "app.ping") writer.enqueue(encodeLine({ jsonrpc: "2.0", id: m.id, result: {} }));
      else events.push({ at: performance.now(), event: m.params?.event ?? m.params });
    }
  },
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
await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "local-model-e2e", features: [] });

const failures: string[] = [];
const check = (what: string, ok: boolean, saw?: unknown): void => { console.log(`${ok ? "ok   " : "FAIL "} ${what}${ok ? "" : `: ${JSON.stringify(saw)?.slice(0, 400)}`}`); if (!ok) failures.push(what); };

interface Said { text: string; tools: string[]; notes: string[]; firstMs: number; ms: number; error?: string }
/** One message, and all that came of it, as the app's events tell it. */
async function say(session: string, text: string, images?: { n: number; path: string }[]): Promise<Said> {
  const from = events.length, at = performance.now();
  await request("session.send", { id: session, message: { text, clientMessageId: crypto.randomUUID(), ...(images === undefined ? {} : { images }) } });
  const mine = () => events.slice(from).filter((e) => e.event?.sessionId === session);
  const until = Date.now() + 240_000;
  while (Date.now() < until && !mine().some((e) => e.event.type === "turn_completed")) await Bun.sleep(20);
  const all = mine();
  const first = all.find((e) => e.event.type === "assistant_delta" || e.event.type === "assistant_message" || e.event.type === "tool_call");
  const error = all.find((e) => e.event.type === "agent_error")?.event.message as string | undefined;
  const out: Said = {
    text: all.filter((e) => e.event.type === "assistant_message").map((e) => e.event.text).join("\n"),
    tools: all.filter((e) => e.event.type === "tool_call").map((e) => e.event.name),
    notes: all.filter((e) => e.event.type === "continuity_warning" && e.event.warning === "local_model").map((e) => e.event.text),
    firstMs: Math.round((first?.at ?? performance.now()) - at), ms: Math.round(performance.now() - at),
    ...(error === undefined ? {} : { error }),
  };
  console.log(`     > ${text}\n     < [${out.firstMs} ms, ${out.ms} ms] ${out.tools.length > 0 ? `(${out.tools.join(", ")}) ` : ""}${out.text.replaceAll("\n", " ").slice(0, 300)}${error === undefined ? "" : ` ERROR ${error}`}`);
  return out;
}
/** The engine's process memory now, in MB. */
function engineMemory(): number | undefined {
  if (process.platform === "win32") {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", "(Get-Process llama-server -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"], { encoding: "utf8" });
    return Number(r.stdout) > 0 ? Math.round(Number(r.stdout) / 1_048_576) : undefined;
  }
  const r = spawnSync("ps", ["-axo", "rss=,comm="], { encoding: "utf8" });
  const line = r.stdout.split("\n").filter((l) => l.includes("llama-server"));
  return line.length === 0 ? undefined : Math.round(line.reduce((n, l) => n + Number(l.trim().split(/\s+/)[0]), 0) / 1024);
}

try {
  const state = await request("setup.state", {});
  const model = state.localModel as { model: string; name: string } | undefined;
  check("the engine says this computer has a local model", model !== undefined, state);
  check(withProvider ? "the person's default model is theirs" : "nothing is set up", withProvider ? state.default?.model === OWN : state.ready === false && state.default === undefined, state);
  const { bots } = await request("bot.list", {});
  const bot = bots[0].mainSession as string;
  await request("session.attach", { id: bot });

  const cold = await say(bot, "Hello! Who are you, in one sentence?");
  check("a bot answers", cold.text.length > 0 && cold.error === undefined, cold);
  const fact = await say(bot, "What is the capital of Australia? One word.");
  check("a fact", /canberra/i.test(fact.text), fact);
  const read = await say(bot, `What is on my shopping list? It is in ${join(userHome, "notes", "shopping.txt")}`);
  check("reads a file and says what is in it", read.tools.some((t) => t.toLowerCase() === "read") && /milk/i.test(read.text) && /coffee/i.test(read.text), read);
  const thread = await say(bot, "How many things were on that list?");
  check("follows the conversation", /\b(4|four)\b/i.test(thread.text), thread);
  const picture = readFileSync(join(import.meta.dir, "..", "..", "packages", "core", "test", "local-model", "note.png"));
  const { path } = await request("session.stageImage", { id: bot, mediaType: "image/png", dataBase64: picture.toString("base64") });
  const seen = await say(bot, "What does the note in this picture say? [Image #1]", [{ n: 1, path }]);
  check("reads a short text in a picture", /thursday/i.test(seen.text), seen);
  const memoryMb = engineMemory();

  const code = await request("agent.start", { backend: "moss-code", computer: "Studio", root: "home/Studio/notes", prompt: "List the files in this folder." }).then((r) => r.session as string, (err: Error) => err);
  let agent: Said | undefined;
  if (typeof code === "string") {
    await request("session.attach", { id: code });
    const until = Date.now() + 240_000;
    const done = async () => (await request("session.history", { id: code, limit: 200 })).events as { type: string; text?: string }[];
    while (Date.now() < until && !(await done()).some((e) => e.type === "turn_completed")) await Bun.sleep(200);
    const all = await done();
    const text = all.filter((e) => e.type === "assistant_message").map((e) => e.text).join("\n");
    console.log(`     MOSS's agent: ${text.replaceAll("\n", " ").slice(0, 300)}`);
    // Windows: a coding agent runs its commands in MOSS's sandbox, which the person sets up once with a button, whatever the model. A runner's isn't.
    if (process.platform === "win32") check("MOSS's agent says what to set up first", all.some((e) => e.type === "hook_notice" && /isn't set up on this environment yet/.test(e.text ?? "")), all);
    else check("MOSS's agent answers in a folder", /shopping/i.test(text), all.filter((e) => e.type !== "user_message"));
    if (withProvider) check("and says the local model did", all.some((e) => e.type === "continuity_warning"), all.map((e) => e.type));
  } else check("MOSS's agent starts", false, code.message);

  const notes = [cold, fact, read, thread, seen].map((s) => s.notes.length);
  check(withProvider ? "each turn without a connection says the local model answered" : "nothing is said about a connection", notes.every((n) => n === (withProvider ? 1 : 0)), notes);
  const kept = existsSync(join(home, "settings.json")) ? (JSON.parse(readFileSync(join(home, "settings.json"), "utf8")) as { provider?: { model?: string } }).provider?.model : undefined;
  check("the settings name the person's choice and no other", kept === (withProvider ? OWN : undefined), kept);
  const listed = (await request("models.list", {})).default as string | undefined;
  check("the default shown", listed === (withProvider ? OWN : model?.model), listed);

  // Coming back to a long chat: the engine let go, what it had read kept, and the next message answered without reading it again.
  const long = await say(bot, `Here is my log. The code word is walnut.\n${"The harbour keeper wrote down the wind, the tide and the names of the boats that came in before the rain. ".repeat(200)}\nSay only: read.`);
  const letGo = async (): Promise<boolean> => { for (let i = 0; i < 300 && engineMemory() !== undefined; i++) await Bun.sleep(200); return engineMemory() === undefined; };
  check("the engine is let go", await letGo());
  const readingDir = join(home, "sessions-runtime", "local-model");
  const keptFiles = (): string[] => (existsSync(readingDir) ? readdirSync(readingDir).flatMap((d) => readdirSync(join(readingDir, d)).map((f) => join(readingDir, d, f))) : []);
  check("what was read of the chat is kept", keptFiles().some((f) => f.endsWith(`${bot}.kv`)), keptFiles());
  if (process.platform !== "win32") check("for this account alone", [readingDir, ...keptFiles()].every((f) => (statSync(f).mode & 0o077) === 0), keptFiles());
  const comeBack = await say(bot, "What is the code word in my log?");
  check("the chat goes on as it was", /walnut/i.test(comeBack.text), comeBack);
  check("without being read again", comeBack.firstMs < long.firstMs / 2, { read: long.firstMs, back: comeBack.firstMs });
  await letGo();
  // A session's deletion asks the person with a card, so the row for it is a test (`test/local-model/local-model.test.ts`).
  if (typeof code === "string" && process.platform !== "win32") check("the agent's session is kept too", keptFiles().some((f) => f.endsWith(`${code}.kv`)), keptFiles());
  await request("settings.set", { computer: "Studio", id: "model.local", value: false });
  for (let i = 0; i < 50 && existsSync(readingDir); i++) await Bun.sleep(100);
  check("turned off, nothing of it stays", !existsSync(readingDir), keptFiles());
  console.log(JSON.stringify({
    longFirstMs: long.firstMs, comeBackFirstMs: comeBack.firstMs,
    model: model?.model, provider: withProvider, target: `${process.platform}-${process.arch}`, processors: cpus().length, totalGb: Math.round(totalmem() / 2 ** 30),
    coldFirstMs: cold.firstMs, nextFirstMs: fact.firstMs, readFileMs: read.ms, pictureFirstMs: seen.firstMs, engineMemoryMb: memoryMb, stagedMb: Math.round(folderBytes(dir) / 1_048_576), failures,
  }));
} catch (err) {
  failures.push(err instanceof Error ? err.stack ?? err.message : String(err));
  console.error(failures.at(-1));
} finally {
  socket.end();
  await daemon.stop();
  check("nothing of the engine is left running", engineMemory() === undefined, engineMemory());
  // The runner is thrown away. On a Mac a bot's small disk may still be letting go of its folder.
  try { rmSync(root, { recursive: true, force: true }); } catch (err) { console.log(`its folder stays on the runner: ${(err as Error).message}`); }
}
process.exit(failures.length === 0 ? 0 : 1);
