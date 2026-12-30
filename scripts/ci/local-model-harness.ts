// What the two proofs on a runner share (local-model-e2e.ts, no-internet-e2e.ts): MOSS's engine from source on a throwaway home, the model found as
// an installed app's is (the folder laid out as an app is, with `local-model` in its resources, and the home holding the record an app leaves of
// itself; nothing tells the engine where to look), and a connection to it as an app has one.
//
// `MOSS_E2E_MODEL`: a folder the first proof leaves the downloaded model in, for the second, which has no way to it.
//
// `MOSS_E2E_PROVIDER`: the address of a provider the person has set up (scripts/ci/pretend-provider.ts), with a dummy key and a default model.
// On a runner only: it starts the model. Never on a person's computer.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ConnWriter, encodeLine, LineDecoder, METHODS, MOSS_PROTOCOL_VERSION, type WritableSocket } from "../../packages/protocol/src/index";
import { engineEndpoint } from "../../packages/protocol/src/rendezvous";
import { writeCredentialMaterial } from "../../packages/core/src/auth/credential-material";
import { FileSecretStore } from "../../packages/core/src/auth/secret-store";
import { startDaemon } from "../../packages/core/src/daemon";
import { MemoryNetwork } from "../../packages/core/src/links/memory-wire";
import { ANTHROPIC_CREDENTIAL_SECRET_NAME } from "../../packages/core/src/runtime-sdk/keychain";
import { modelsRoot } from "../../packages/core/src/local-model/where";
import { USAGE_INERT } from "../../packages/core/src/usage/wiring";

if (process.env.GITHUB_ACTIONS !== "true") { console.error("runs on a GitHub runner only"); process.exit(2); }
const resources = resolve(process.argv[2] ?? "");
export const dir = join(resources, "local-model");
export const providerUrl = process.env.MOSS_E2E_PROVIDER;
if (!existsSync(join(dir, "local-model.json"))) { console.error(`no staged local model at ${dir}`); process.exit(2); }

// A folder named as a person's own is, not a temp folder's row of random letters: a small model copies a path letter by letter.
export const root = join(realpathSync(homedir()), providerUrl !== undefined ? "moss-offline" : "moss-fresh");
mkdirSync(root);
export const home = join(root, "Studio"), userHome = join(root, "sam");
mkdirSync(home); mkdirSync(join(userHome, "notes"), { recursive: true });
writeFileSync(join(userHome, "notes", "shopping.txt"), "milk\neggs\nbread\ncoffee\n");
process.env.HOME = userHome;
process.env.USERPROFILE = userHome;
mkdirSync(join(home, "apps"));
const app = process.platform === "darwin" ? dirname(dirname(resources)) : dirname(resources);
writeFileSync(join(home, "apps", "moss.json"), JSON.stringify({ record: 1, program: "moss", bundlePath: app, release: "0.124.0", carries: { engine: true, host: false }, seenAt: Date.now() }), { mode: 0o600 });
const kept = process.env.MOSS_E2E_MODEL;
if (kept !== undefined && existsSync(kept)) cpSync(kept, modelsRoot(home), { recursive: true });
const secrets = new FileSecretStore(join(root, "secrets.json"));
export const OWN = "anthropic/claude-opus-5-5";
if (providerUrl !== undefined) {
  await writeCredentialMaterial(secrets, ANTHROPIC_CREDENTIAL_SECRET_NAME, { kind: "api-key", key: "dummy-key-no-service-knows" });
  writeFileSync(join(home, "settings.json"), JSON.stringify({ schemaVersion: 3, provider: { model: OWN }, providers: { anthropic: { baseUrl: providerUrl } } }));
}

/** The engine is let go this soon, not after five minutes, so the proof can come back to a chat after it. */
const IDLE_MS = 4_000;
const net = new MemoryNetwork();
export const daemon = await startDaemon({
  home, secrets, appPeer: "none", usage: USAGE_INERT, localModelIdleMs: IDLE_MS,
  links: { wire: (k: { publicKey: never }) => net.endpoint(k.publicKey), handshake: null, publicTime: null, mainComputer: { watchSleep: false, monotonic: () => performance.now() }, watch: () => () => {}, self: { name: "Studio" } } as never,
  parts: { userHome },
});
await daemon.mossParts.ready;

const decoder = new LineDecoder();
const pending = new Map<number, (m: { result?: any; error?: { message: string } }) => void>();
export const events: { at: number; event: any }[] = [];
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
export const request = async (method: string, params?: unknown): Promise<any> => {
  const id = next++;
  writer.enqueue(encodeLine({ jsonrpc: "2.0", id, method, params }));
  const m = await new Promise<{ result?: any; error?: { message: string } }>((r) => pending.set(id, r));
  if (m.error !== undefined) throw new Error(`${method}: ${m.error.message}`);
  return m.result;
};
await request(METHODS.hello, { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: readFileSync(join(home, "run", "app.token"), "utf8"), clientName: "local-model-e2e", features: [] });

export const failures: string[] = [];
export const check = (what: string, ok: boolean, saw?: unknown): void => { console.log(`${ok ? "ok   " : "FAIL "} ${what}${ok ? "" : `: ${JSON.stringify(saw)?.slice(0, 400)}`}`); if (!ok) failures.push(what); };

export interface Said { text: string; tools: string[]; notes: string[]; /** How often its line said that the model is being loaded. */ loading: number; firstMs: number; ms: number; error?: string }
/** One message, and all that came of it, as the app's events tell it. */
export async function say(session: string, text: string, images?: { n: number; path: string }[]): Promise<Said> {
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
    loading: all.filter((e) => e.event.type === "turn_step" && e.event.text === "Loading the local model").length,
    firstMs: Math.round((first?.at ?? performance.now()) - at), ms: Math.round(performance.now() - at),
    ...(error === undefined ? {} : { error }),
  };
  console.log(`     > ${text}\n     < [${out.firstMs} ms, ${out.ms} ms] ${out.tools.length > 0 ? `(${out.tools.join(", ")}) ` : ""}${out.text.replaceAll("\n", " ").slice(0, 300)}${error === undefined ? "" : ` ERROR ${error}`}`);
  return out;
}
/** The engine's process memory now, in MB. */
export function engineMemory(): number | undefined {
  if (process.platform === "win32") {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", "(Get-Process llama-server -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"], { encoding: "utf8" });
    return Number(r.stdout) > 0 ? Math.round(Number(r.stdout) / 1_048_576) : undefined;
  }
  const r = spawnSync("ps", ["-axo", "rss=,comm="], { encoding: "utf8" });
  const line = r.stdout.split("\n").filter((l) => l.includes("llama-server"));
  return line.length === 0 ? undefined : Math.round(line.reduce((n, l) => n + Number(l.trim().split(/\s+/)[0]), 0) / 1024);
}

/** Runs a proof, ends the engine, and ends with what failed. */
export async function prove(what: () => Promise<void>): Promise<never> {
  try {
    await what();
  } catch (err) {
    failures.push(err instanceof Error ? err.stack ?? err.message : String(err));
    console.error(failures.at(-1));
  } finally {
    socket.end();
    await daemon.stop();
    if (kept !== undefined && !existsSync(kept) && existsSync(modelsRoot(home))) cpSync(modelsRoot(home), kept, { recursive: true });
    check("nothing of the engine is left running", engineMemory() === undefined, engineMemory());
    // The runner is thrown away. On a Mac a bot's small disk may still be letting go of its folder.
    try { rmSync(root, { recursive: true, force: true }); } catch (err) { console.log(`its folder stays on the runner: ${(err as Error).message}`); }
  }
  if (failures.length > 0) console.log(`FAILED: ${failures.join("; ")}`);
  process.exit(failures.length === 0 ? 0 : 1);
}
