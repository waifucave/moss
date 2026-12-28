// MOSS Cloud from end to end: the person turns it on, and a bot's turn goes from the embedded runtime through the plugin's worker, the core's fetch with the
// MOSS account's token and the service itself (services/cloud, on wrangler's local runtime) to a made-up upstream and back, with a tool call and a picture.
//
// ISOLATION: a temp home, stores in memory or under it, everything on loopback; no account, no key and no provider is real.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { query as sdkQuery } from "@waifucave/clover-agent-sdk";
import { harnessReady, startCloud, type CloudHarness } from "../../../../services/cloud/test/node/harness";
import { ALLOWANCE_NOTE, AllowanceWait, withAllowanceWait } from "../../src/allowance-wait";
import { FileSecretStore } from "../../src/auth/secret-store";
import { botPaths } from "../../src/bots/paths";
import type { BotSessionContext, EffectiveBot } from "../../src/bots/service";
import { FakeApprovalBroker } from "../../src/contracts/fakes/approval-broker";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { MemorySecretStore } from "../../src/contracts/fakes/secret-store";
import { Secret } from "../../src/contracts/secret-store";
import type { TurnControl, TurnInput } from "../../src/contracts/session-host";
import { accountTokenSource } from "../../src/identity/account-tokens";
import { startPluginHost } from "../../src/plugin-host/daemon-host";
import { keychainService } from "../../src/profile";
import { internalEligibleProviderIds, internalRoleEffectiveTag, type Settings } from "../../src/settings";
import { buildInternalProvider } from "../../src/providers/internal-provider";
import { buildDevBundledPlugins, devBundledSource, stageBundledPlugins, stagedBundledDir } from "../../src/registry/bundled-stage";
import { openPluginRegistry } from "../../src/registry/open";
import { accountUseOn } from "../../src/runtime-sdk/account-use";
import { createHostCredentialBroker } from "../../src/runtime-sdk/host-credentials";
import { startModelPlugins, type StartedModelPlugins } from "../../src/runtime-sdk/model-plugins/start";
import { createPluginAuth, type PluginAuth } from "../../src/runtime-sdk/plugin-auth";
import { BotSessionDriver } from "../../src/runtime-sdk/turn-loop/driver";
import { botProviderFill } from "../../src/runtime-sdk/turn-loop/provider-fill";
import { describeWithEmbeddedRuntime } from "../helpers/embedded-runtime";

setDefaultTimeout(120_000);
const REPO_PLUGINS = join(import.meta.dir, "../../../../plugins");
const PLUGIN = "moss/model-moss-cloud", MODEL = "moss-cloud/claude-haiku-5-5";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let home: string, cloud: CloudHarness, started: StartedModelPlugins, auth: PluginAuth;
let ph: Awaited<ReturnType<typeof startPluginHost>>, opened: Awaited<ReturnType<typeof openPluginRegistry>>;
/** The account signed in here. */
let account: string | undefined = "somebody-else";
const watchers: ((view: { signedIn: boolean }) => void)[] = [];
const client = {
  mint: async (audience: string) => (account === undefined ? null : { value: new Secret(cloud.token(account, audience)), expiresAt: Date.now() + 200_000 }),
  watch: (fn: (view: { signedIn: boolean }) => void) => { watchers.push(fn); return () => {}; },
};
const signIn = (as: string | undefined): void => { account = as; for (const fn of watchers) fn({ signedIn: as !== undefined }); };
/** What was sent to MOSS Cloud. */
const reached: string[] = [];
const contract = new MemorySecretStore();

beforeAll(async () => {
  if (!harnessReady()) throw new Error("this test needs node and the repository's install (wrangler)");
  home = realpathSync(mkdtempSync(join(tmpdir(), "moss-cloud-e2e-")));
  cloud = await startCloud({ vars: { ALLOWED_ACCOUNTS: "ada", OWNER_ACCOUNTS: "ada" } });
  await buildDevBundledPlugins({ sources: REPO_PLUGINS, ids: ["moss"], mossHome: home });
  const staged = stageBundledPlugins({ ...devBundledSource(home)!, out: stagedBundledDir(home) });
  mkdirSync(join(home, "plugins"), { recursive: true });
  opened = await openPluginRegistry({ mossHome: home, os: "macos", broker: new FakeApprovalBroker({ clock: new FakeClock() }), secrets: contract, bundledDirs: [staged.dir!], settleMs: 50, tryServices: true });
  ph = await startPluginHost({ home, computer: "Studio", registry: opened.registry, secrets: contract, bundledDigests: staged.digests });
  started = await startModelPlugins({
    registry: opened.registry, host: ph.host, pluginSecrets: ph.pluginSecrets, home, secrets: new FileSecretStore(join(home, "secrets")),
    addApiHandlers: (h) => ph.addApiHandlers(h), serveCodeAdapters: true, log: () => {},
    accountTokens: () => accountTokenSource(account === undefined ? undefined : client, { now: () => Date.now() }), accountUse: (id) => accountUseOn(contract, id),
    // cloud.waifucave.com is the service above; no other host is there.
    fetch: async (url, init) => {
      const u = new URL(url);
      if (u.host !== "cloud.waifucave.com") return new Response("nobody", { status: 599 });
      reached.push(u.pathname);
      return globalThis.fetch(`${cloud.url}${u.pathname}`, init);
    },
  });
  await started.settled;
  auth = createPluginAuth({ registry: opened.registry, host: ph.host, secrets: new FileSecretStore(join(home, "secrets")), pluginSecrets: contract, account: async () => ({ signedIn: account !== undefined }) });
}, 300_000);

afterAll(async () => {
  started?.stop();
  await ph?.close();
  opened?.close();
  await cloud?.stop();
  rmSync(home, { recursive: true, force: true });
});

const control = (record: TurnControl["record"] = () => {}): TurnControl => ({ origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record });
const user = (text: string, extra: Partial<TurnInput> = {}): TurnInput => ({ from: "user", text, device: "d_1", sentAt: Date.now(), clientMessageId: crypto.randomUUID(), ...extra }) as TurnInput;

function context(): BotSessionContext {
  const bot: EffectiveBot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: MODEL, modelFrom: "default", userLayer: [] };
  return {
    botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"),
    caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" },
    current: () => bot, memoryBlock: () => "<memory>\nnothing yet\n</memory>", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false,
  } as unknown as BotSessionContext;
}

/** The bot's own driver, as the engine makes it. */
const driverFor = (spawn: unknown, ctx: BotSessionContext): BotSessionDriver => {
  const secrets = new FileSecretStore(join(home, "secrets"));
  return new BotSessionDriver(ctx, {
    home, spawn, query: sdkQuery, canUseTool: () => async (_n: string, input: unknown) => ({ behavior: "allow" as const, updatedInput: input as Record<string, unknown> }),
    sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {},
    provider: botProviderFill({ home, broker: createHostCredentialBroker({ secrets, keychainService: keychainService(undefined, home) }), secrets, modelPlugins: () => started.plugins }),
  } as never);
};

/** A row, guarded by the harness: a Worker that ends mid-row fails the row at once with why, not at its timeout. */
function row(name: string, body: () => Promise<void>): void {
  test(name, async () => {
    await cloud.guard(body());
  });
}

describeWithEmbeddedRuntime("MOSS Cloud, from MOSS's engine to the upstream and back", (spawn) => {
  row("it is asked nothing until the person turns it on, and an account that isn't on the list is told so", async () => {
    expect((await auth.list(PLUGIN))[0]!.state).toBe("signed-out");
    expect(await ph.host.invoke({ pluginId: PLUGIN, handler: "usage", method: "plan", args: { now: Date.now(), reports: {} }, caller: { kind: "core" } })).toEqual({ notInstalled: true });
    expect(reached).toEqual([]);
    await expect(auth.signIn(PLUGIN, 0)).rejects.toThrow("MOSS Cloud isn't open to this account yet.");
    expect([...await auth.signedInProviders()]).toEqual([]);
  });

  row("a bot looks at a picture with a tool and answers; the upstream gets the model's own name, the tools and the picture, and nothing that says who asked", async () => {
    signIn("ada");
    expect(await auth.signIn(PLUGIN, 0)).toEqual({ state: "signed-in" });
    expect([...await auth.signedInProviders()]).toEqual(["moss-cloud"]);
    const ctx = context();
    mkdirSync(ctx.paths.scratch, { recursive: true });
    const picture = join(ctx.paths.scratch, "dot.png");
    writeFileSync(picture, PNG);
    cloud.plan({ toolCall: { id: "call_1", name: "Read", arguments: JSON.stringify({ file_path: picture }) }, thinking: { text: "I'll look.", signature: "c2lnbmF0dXJl" }, usage: { input: 100, writeHour: 8_900, output: 30 } }, { text: ["A single ", "dot."], usage: { input: 200, cached: 9_000, output: 5 } });
    const driver = driverFor(spawn, ctx);
    try {
      const end = await driver.turn(user("what is on it?", { images: [{ n: 1, path: picture }] }), control());
      expect(end).toMatchObject({ reason: "end_turn" });
      expect(JSON.stringify(end)).toContain("A single dot.");
    } finally {
      await driver.stop();
    }
    const [first, second] = cloud.sent();
    expect(first!.headers["x-api-key"]).toBe("made-up-upstream-key");
    expect(first!.body).toMatchObject({ model: "vendor-haiku", stream: true, thinking: { type: "adaptive" }, output_config: { effort: "high" } });
    expect((first!.body.tools as { name: string }[]).map((t) => t.name)).toContain("Read");
    // The picture itself, after the tool's result.
    expect(JSON.stringify(first!.body)).not.toContain(PNG.toString("base64"));
    expect(JSON.stringify(second!.body)).toContain(PNG.toString("base64"));
    const messages = second!.body.messages as { role: string; content: { type: string; [k: string]: unknown }[] }[];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[2]!.content.map((c) => c.type)).toContain("tool_result");
    // Its thinking goes back as it gave it, and the beginning is the same both times and marked to be kept for an hour: the upstream's cache works on that.
    expect(messages[1]!.content[0]).toEqual({ type: "thinking", thinking: "I'll look.", signature: "c2lnbmF0dXJl" });
    const plain = (v: unknown) => JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x));
    expect(plain(second!.body.system)).toBe(plain(first!.body.system));
    expect(plain(second!.body.tools)).toBe(plain(first!.body.tools));
    expect(plain(messages).startsWith(plain(first!.body.messages).slice(0, -1))).toBe(true);
    for (const s of [first, second]) {
      const marks = [...JSON.stringify(s!.body).matchAll(/"cache_control":(\{[^}]*\})/g)].map((m) => m[1]);
      expect(marks.length).toBeGreaterThan(1);
      expect(marks.length).toBeLessThanOrEqual(4);
      expect(new Set(marks)).toEqual(new Set(['{"type":"ephemeral","ttl":"1h"}']));
    }
    for (const s of cloud.sent()) expect(JSON.stringify(s.headers)).not.toMatch(/ada|b_luna|studio/i);
  });

  row("the day's part that is used is read as a plan's window, and a title is written by the same model", async () => {
    const { reading } = await ph.host.invoke<{ reading: { windows: { id: string; usedPercent: number }[] } }>({ pluginId: PLUGIN, handler: "usage", method: "plan", args: { now: Date.now(), reports: {} }, caller: { kind: "core" } });
    // 8,900 tokens kept for an hour, 300 only read, 9,000 read before and 35 written: 0.0019 dollars of 0.15.
    expect(reading.windows.map((w) => [w.id, w.usedPercent])).toEqual([["day", 1.3], ["everyone", 0]]);
    expect(internalEligibleProviderIds().has("moss-cloud")).toBe(true);
    const settings = { provider: { model: MODEL } } as unknown as Settings;
    expect(internalRoleEffectiveTag(settings, "titles.model", { credentialed: new Set(["moss-cloud"]) }) as string).toBe(MODEL);
    expect(internalRoleEffectiveTag(settings, "reviewer.model", { credentialed: new Set(["moss-cloud"]) }) as string).toBe(MODEL);
    const built = buildInternalProvider({ providerId: "moss-cloud", secrets: new FileSecretStore(join(home, "secrets")), settings });
    if ("refusal" in built) throw new Error(built.refusal.detail);
    cloud.plan({ text: ["A dot"] });
    let title = "";
    for await (const e of built.provider.streamTurn({ model: "claude-haiku-5-5", instructions: "Name it.", input: [{ type: "message", role: "user", content: "a dot" }], tools: [], reasoningEffort: "low" } as never)) if (e.type === "text_delta") title += e.delta;
    expect(title).toBe("A dot");
  });

  row("the day used up in the middle of a turn: no error, the message waits until midnight UTC, and the service isn't asked again before", async () => {
    // One answer that uses the whole day and more, with a tool call after which the turn wants to go on.
    cloud.plan({ toolCall: { id: "call_2", name: "Bash", arguments: JSON.stringify({ command: "true" }) }, usage: { input: 0, output: 400_000 } });
    const wait = new AllowanceWait({ name: () => "MOSS Cloud", local: () => false, resume: () => {}, stillWaits: () => true, history: () => [] });
    const driver = withAllowanceWait((ctx) => driverFor(spawn, ctx), wait)(context());
    const said: { type: string; [k: string]: unknown }[] = [];
    try {
      const before = cloud.sent().length;
      expect(await driver.turn(user("go"), control((e) => { said.push(e); }))).toEqual({ reason: "interrupted", held: true });
      expect(cloud.sent()).toHaveLength(before + 1);
      expect(said.filter((e) => e.type === "agent_error")).toEqual([]);
      expect(said.filter((e) => e.type === "tool_call")).toHaveLength(1);
      const note = said.find((e) => e.type === "continuity_warning" && e.warning === ALLOWANCE_NOTE)!;
      const midnight = new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000);
      expect(note.text).toContain(`until ${midnight.getDate() === new Date().getDate() ? "" : "tomorrow at "}${String(midnight.getHours()).padStart(2, "0")}:00,`);
      const asked = reached.length;
      expect(await driver.turn(user("and now?"), control())).toEqual({ reason: "interrupted", held: true });
      expect(reached).toHaveLength(asked);
      expect(wait.goesOn("b_luna")).toBeDefined();
    } finally {
      wait.close();
      await driver.stop();
    }
  });

  row("signed out of the account, it isn't had any more and nothing is sent", async () => {
    signIn(undefined);
    const before = reached.length;
    expect([...await auth.signedInProviders()]).toEqual([]);
    expect(await ph.host.invoke({ pluginId: PLUGIN, handler: "usage", method: "plan", args: { now: Date.now(), reports: {} }, caller: { kind: "core" } })).toEqual({ notInstalled: true });
    expect(reached).toHaveLength(before);
  });
});
