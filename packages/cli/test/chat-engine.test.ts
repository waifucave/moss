// `moss` in a terminal against a real engine: the acceptance runs' engine from source on a throwaway home, its made-up model
// provider on this machine, and the command itself in a pseudo terminal beside them. This test speaks as MOSS's window, so a card
// is answered "elsewhere". Linux, in the job that has a Secret Service of its own (scripts/with-private-secret-service.sh): the
// engine and the terminal share the terminal's token through it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { MOSS_PROTOCOL_VERSION } from "@waifucave/moss-protocol";
import { hello, type MossClient } from "../../../scripts/acceptance/client";
import { startFakeAnthropic, type FakeProvider } from "../../../scripts/acceptance/fake-anthropic";
import { USAGE_INERT_ENV } from "../../core/src/usage/wiring";

const REPO = resolve(import.meta.dir, "..", "..", "..");
const ENGINE = resolve(import.meta.dir, "../../../scripts/acceptance/daemon.ts");
/** MOSS's own plugin; the model provider is one of those inside it (plugins/moss/plugins/model-anthropic). */
const MOSS_PLUGIN = dirname(resolve(import.meta.dir, "../../../plugins/moss/moss.json"));
const KEY = "sk-ant-acceptance-dummy-terminal-chat";

/** What a terminal shows after what was written to it: the few movements Ink makes (up, to the line's start, a line or all cleared). */
class Screen {
  lines = [""]; row = 0; column = 0; private cut = "";
  write(more: string): void {
    // A movement may come in two pieces: its beginning waits for the rest.
    const all = this.cut + more, at = all.search(/\u001b(?:\[[0-9;?]*)?$/), text = at < 0 ? all : all.slice(0, at);
    this.cut = at < 0 ? "" : all.slice(at);
    for (const m of text.matchAll(/\u001b\[([0-9;?]*)([A-Za-z])|\u001b[^[]|[\s\S]/g)) {
      const [all, arg, move] = m;
      if (move === "A") this.row = Math.max(0, this.row - Number(arg || 1));
      else if (move === "G") this.column = Number(arg || 1) - 1;
      else if (move === "H") { this.row = 0; this.column = 0; }
      else if (move === "K") this.lines[this.row] = arg === "2" ? "" : this.lines[this.row]!.slice(0, this.column);
      else if (move === "J" && (arg === "2" || arg === "3")) this.lines = [""];
      else if (all === "\r") this.column = 0;
      else if (all === "\n") this.row++;
      else if (all.length === 1 && all >= " ") { const l = this.lines[this.row]!.padEnd(this.column); this.lines[this.row] = l.slice(0, this.column) + all + l.slice(this.column + 1); this.column++; }
      while (this.lines.length <= this.row) this.lines.push("");
    }
  }
  get text(): string { return this.lines.map((l) => l.trimEnd()).join("\n"); }
}

async function until<T>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>, more: () => string, ms = 90_000): Promise<T> {
  for (const end = Date.now() + ms; ;) {
    const v = await look();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`not within ${ms / 1000} s: ${what}\n${more()}`);
    await Bun.sleep(50);
  }
}

describe.skipIf(process.platform !== "linux" || process.env.MOSS_PRIVATE_SECRET_SERVICE === undefined)("moss in a terminal, against a real engine", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "tc-")), home = join(root, "home"), user = join(root, "user"), log = join(root, "engine.log");
  const written = join(user, ".notes", "written.txt");
  const kept = ["PATH", "SHELL", "DBUS_SESSION_BUS_ADDRESS", "MOSS_PRIVATE_SECRET_SERVICE", "XDG_RUNTIME_DIR"].flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]]));
  const env: Record<string, string> = {
    ...Object.fromEntries(kept), HOME: user, TMPDIR: join(root, "tmp"), MOSS_TMPDIR: join(root, "tmp"), LANG: "en_US.UTF-8", MOSS_HOME: home, MOSS_PROFILE: "dev",
    MOSS_KEYCHAIN_SERVICE: "com.waifucave.moss.core.test.terminal-chat", MOSS_TEST_KEYCHAIN: join(root, "none.keychain-db"),
  };
  let fake: FakeProvider, engine: ChildProcess | undefined, app: MossClient, session = "";
  const engineSaid = (): string => { try { return `the engine's last lines:\n${readFileSync(log, "utf8").split("\n").slice(-25).map((l) => l.slice(0, 300)).join("\n")}`; } catch { return "the engine wrote nothing"; } };

  beforeAll(async () => {
    for (const d of [home, user, env.TMPDIR!]) mkdirSync(d, { recursive: true, mode: 0o700 });
    fake = startFakeAnthropic({ key: KEY, writePath: written, writeContent: "from the terminal\n" });
    writeFileSync(join(home, "settings.json"), `${JSON.stringify({ schemaVersion: 1, providers: { anthropic: { baseUrl: fake.url } } })}\n`, { mode: 0o600 });
    // MOSS's own plugins (the model provider is one of them), as an engine from source takes them.
    const built = spawnSync(process.execPath, ["-e", `
      const { buildDevBundledPlugins } = await import(${JSON.stringify(join(REPO, "packages/core/src/registry/bundled-stage.ts"))});
      await buildDevBundledPlugins({ sources: ${JSON.stringify(dirname(MOSS_PLUGIN))}, ids: [${JSON.stringify(basename(MOSS_PLUGIN))}], mossHome: ${JSON.stringify(home)} });
    `], { cwd: REPO, env: { ...env, ...USAGE_INERT_ENV }, encoding: "utf8", timeout: 400_000 });
    if (built.status !== 0) throw new Error(`MOSS's plugins didn't build: ${(built.stderr ?? "").slice(-600)}`);
    const out = openSync(log, "a");
    engine = spawn(process.execPath, [ENGINE], {
      cwd: REPO, detached: true, stdio: ["ignore", out, out],
      env: { ...env, ...USAGE_INERT_ENV, MOSS_ACCEPT_TIME_SCALE: "3", MOSS_ACCEPTANCE_RUN_PID: String(process.pid), MOSS_ACCEPTANCE_USER_HOME: user },
    });
    closeSync(out);
    app = await until("the engine answers MOSS's window", async () => {
      if (engine!.exitCode !== null) throw new Error(`the engine ended (${engine!.exitCode})\n${engineSaid()}`);
      if (!existsSync(join(home, "run", "app.token"))) return undefined;
      return hello(join(home, "run", "core.sock"), "app", readFileSync(join(home, "run", "app.token"), "utf8").trim(), "moss-terminal-chat-test", MOSS_PROTOCOL_VERSION).then((r) => r.client, () => undefined);
    }, engineSaid, 180_000);
    const provider = "moss/model-anthropic";
    const auth = await until("the provider's sign-ins", () => app.request<{ auth: { index: number; method: string }[] }>("plugin.auth.list", { id: provider }).then((r) => r.auth.find((a) => a.method === "api-key"), () => undefined), engineSaid, 180_000);
    await app.request("plugin.auth.signIn", { id: provider, index: auth.index, key: KEY }, 60_000);
    const bot = await until("MOSS's own bot", () => app.request<{ bots: { id: string; mainSession: string; madeBy: { kind: string } }[] }>("bot.records").then((r) => r.bots.find((b) => b.madeBy.kind === "default"), () => undefined), engineSaid);
    session = bot.mainSession;
    await until("the bot's model", () => app.request("bot.edit", { id: bot.id, patch: { model: "anthropic/claude-sonnet-5-5" } }).then(() => true, () => undefined), engineSaid);
  }, 900_000);

  afterAll(async () => {
    app?.close();
    fake?.close();
    if (engine?.pid === undefined || engine.exitCode !== null) return;
    const ended = new Promise<void>((r) => engine!.once("exit", () => r()));
    engine.kill("SIGTERM");
    await Promise.race([ended, Bun.sleep(20_000)]);
    // What it started stands in its own group.
    try { process.kill(-engine.pid, "SIGKILL"); } catch { /* all gone */ }
  }, 40_000);

  /** `moss` typed in a terminal of 80 columns. */
  function terminal() {
    const screen = new Screen(), decode = new TextDecoder();
    const proc = Bun.spawn([process.execPath, join(REPO, "packages", "cli", "src", "main.ts")], {
      cwd: user, env: { ...env, TERM: "xterm-256color", MOSS_NO_AUTOLAUNCH: "1" },
      terminal: { cols: 80, rows: 40, data: (_t, bytes) => screen.write(decode.decode(bytes, { stream: true })) },
    });
    const more = (): string => `the terminal shows:\n${screen.text}\n${engineSaid()}`;
    const shows = (what: string | RegExp, ms?: number) => until(`the terminal shows ${what}`, () => (typeof what === "string" ? screen.text.includes(what) : what.test(screen.text)), more, ms);
    const press = (keys: string): void => { proc.terminal!.write(keys); };
    return {
      screen, proc, shows, press, more,
      say: async (text: string) => { press(text); await shows(`> ${text}`); press("\r"); await shows(`You:\n${text}`); },
      gone: (what: string) => until(`the terminal no longer shows ${what}`, () => !screen.text.includes(what), more),
    };
  }

  test("the answer streams in, a card is shown until it is answered in MOSS, Ctrl+C stops a turn, and twice leaves", async () => {
    const t = terminal();
    try {
      await t.shows("Your chat with ");

      await t.say("ACCEPTANCE-STREAM a long answer");
      await t.shows(/word\d+ word\d+/);
      expect(t.screen.text).not.toContain("ACCEPTANCE-STREAM-DONE");
      await t.shows("ACCEPTANCE-STREAM-DONE");
      await t.gone("is working...");

      await t.say("ACCEPTANCE-WRITE a file");
      await t.shows("Answer in MOSS or on your phone.");
      // (A long path runs over the line's end.)
      expect(t.screen.text.replace(/\s/g, "")).toContain("/.notes/written.txt");
      type Waiting = { id: string; hash: string; session?: string; options: { id: string; kind: string }[] };
      const card = (await app.request<{ cards: Waiting[] }>("card.list")).cards.find((c) => c.session === session)!;
      // A card is answered in a window: the app says that its own is open and in front, as it does.
      await app.request("presence.report", { windows: [{ window: "main", focused: true, visible: true, showing: null }] });
      const frame = await app.request<{ channel: string }>("card.frame", { id: card.id });
      const answered = await app.request<{ accepted: boolean; reason?: string }>("card.answer", {
        id: card.id, hash: card.hash, option: card.options.find((o) => o.kind === "approve")!.id, proof: { via: "sealed-frame", frame: frame.channel, input: "click", at: Date.now() },
      });
      expect(answered).toEqual({ accepted: true });
      await t.gone("Answer in MOSS or on your phone.");
      await t.shows("ACCEPTANCE-DONE:");
      expect(readFileSync(written, "utf8")).toBe("from the terminal\n");

      await t.say("ACCEPTANCE-SLOW please");
      await t.shows("ACCEPTANCE-SLOW-PARTIAL");
      t.press("\u0003");
      await t.shows("Stopped.");
      await until("the turn is over in the engine", () => app.request<{ session: { status: string } }>("session.get", { id: session }).then((r) => !["prompting", "cancelling"].includes(r.session.status)), t.more);
      expect(t.proc.exitCode).toBeNull();

      t.press("\u0003");
      if (await Promise.race([t.proc.exited.then(() => false), Bun.sleep(500).then(() => true)])) t.press("\u0003");
      expect(await Promise.race([t.proc.exited, Bun.sleep(20_000).then(() => "still there")])).toBe(0);
    } finally { t.proc.kill(); }
  }, 400_000);

  test("opened again, the same conversation stands on top", async () => {
    const t = terminal();
    try {
      await t.shows("You:\nACCEPTANCE-WRITE a file");
      await t.shows("ACCEPTANCE-DONE:");
      t.press("/quit");
      await t.shows("> /quit");
      t.press("\r");
      expect(await Promise.race([t.proc.exited, Bun.sleep(20_000).then(() => "still there")])).toBe(0);
    } finally { t.proc.kill(); }
  }, 200_000);
});
