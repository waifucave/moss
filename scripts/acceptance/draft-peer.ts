// The new-session draft walk only. A second acceptance engine and two real links bound to loopback,
// as in the computers unit. The engines and pairing are disposable. No pairing words go in a picture or log.
import { createSocket } from "node:dgram";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HARNESS_TOKEN_FILE } from "../../packages/core/src/platform/pair/run-files";
import { resolveEndpoint } from "../../packages/core/src/platform/transport";
import { MOSS_PROTOCOL_VERSION } from "../../packages/protocol/src/index";
import { hello } from "./client";
import { enginePartsReady } from "./host-step";

export async function folderLink(repo: string, name: "Alpha" | "Beta"): Promise<Record<string, string>> {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("The paired folder walk needs a GitHub runner");
  const bin = join(repo, "native/link/target/release", process.platform === "win32" ? "moss-link.exe" : "moss-link");
  if (!existsSync(bin)) throw new Error("Missing link for the paired folder walk");
  // An engine that quits with its window comes back on the port the other one knows.
  const port = await new Promise<number>((resolve, reject) => {
    const s = createSocket("udp4");
    s.once("error", reject);
    s.bind(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  return { MOSS_ACCEPTANCE_LINK_BIN: bin, MOSS_ACCEPTANCE_COMPUTER_NAME: name, MOSS_ACCEPTANCE_LINK_PORT: String(port) };
}

async function until<T>(what: string, get: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = Date.now() + 120_000;
  do {
    const value = await get();
    if (value !== undefined) return value;
    await Bun.sleep(200);
  } while (Date.now() < end);
  throw new Error("Not ready for the folder walk: " + what);
}

export async function pairForDraft(alpha: string, beta: string, logs: string) {
  async function connect(home: string, which: string) {
    const run = join(home, "run");
    await until(which + " online", () => existsSync(join(run, HARNESS_TOKEN_FILE)) && enginePartsReady(readFileSync(join(logs, which + ".log"), "utf8")) ? true : undefined);
    const client = async (role: "app" | "cli", file: string) => (await hello(resolveEndpoint(run).path, role, readFileSync(join(run, file), "utf8").trim(), "moss-folders", MOSS_PROTOCOL_VERSION)).client;
    const app = await client("app", "app.token"), terminal = await client("cli", HARNESS_TOKEN_FILE);
    let words: string[] | undefined;
    terminal.onNotification((_m, p) => {
      const o = (p ?? {}) as Record<string, unknown>, ev = (o.event ?? o) as Record<string, unknown>;
      if (ev.type === "pairing_changed" && ev.step === "words" && Array.isArray(ev.words)) words = ev.words;
    });
    await terminal.request("events.subscribe", { areas: ["devices"] });
    return { app, terminal, words: () => words };
  }
  const a = await connect(alpha, "daemon"), b = await connect(beta, "beta");
  try {
    const { qr } = await a.app.request<{ qr: string }>("device.pair.begin");
    const joined = await b.app.request<{ words: string[] }>("device.pair.join", { code: qr });
    const first = await until("Alpha's pairing", a.words), second = await until("Beta's pairing", b.words);
    if (first.length !== 4 || first.join(" ") !== second.join(" ") || first.join(" ") !== joined.words.join(" ")) throw new Error("Pairing did not match");
    type Add = { id: string; hash: string; change?: string; options: { id: string; kind: string }[] };
    const card = await until("the add card", async () => (await a.app.request<{ cards: Add[] }>("card.list")).cards.find(c => c.change === "device-add" && JSON.stringify(c).includes(first.join(" "))));
    // Set up the pairing before opening the window, as in screen-joined. Only the matching device-add card.
    await a.app.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
    const frame = await a.app.request<{ channel: string }>("card.frame", { id: card.id });
    const answer = await a.app.request<{ accepted: boolean }>("card.answer", { id: card.id, hash: card.hash, option: card.options.find(o => o.kind === "approve")!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() } });
    await a.app.request("presence.report", { windows: [] });
    if (!answer.accepted) throw new Error("The pair was not accepted");
    await until("Beta on Alpha", async () => {
      const r = await a.app.request<{ computers: { name: string; state: string }[] }>("computer.list");
      return r.computers.some(c => c.name === "Beta" && c.state === "online") ? true : undefined;
    });
  } finally { a.terminal.close(); b.terminal.close(); a.app.close(); b.app.close(); }
}
