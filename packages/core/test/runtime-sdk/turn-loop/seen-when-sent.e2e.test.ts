// When a request went out, by the real runtime and its Anthropic adapter over a server on this computer: the host hears it once the provider has answered
// the request, before the answer's first word where the runtime says so (`request_sent`, agent SDK 0.0.172), at that word with an older one; and never where
// nothing answers.
import { afterAll, expect, test } from "bun:test";
import { query } from "@waifucave/clover-agent-sdk";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../../../src/auth/secret-store";
import { writeCredentialMaterial } from "../../../src/auth/credential-material";
import { botPaths } from "../../../src/bots/paths";
import { keychainService } from "../../../src/profile";
import { createHostCredentialBroker } from "../../../src/runtime-sdk/host-credentials";
import { MOSS_CREDENTIAL_INVENTORY } from "../../../src/runtime-sdk/keychain";
import { BotSessionDriver } from "../../../src/runtime-sdk/turn-loop/driver";
import { botProviderFill } from "../../../src/runtime-sdk/turn-loop/provider-fill";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describeWithEmbeddedRuntime("when a bot's request went out", (spawn) => {
  /** One turn against `baseUrl`; `at` notes what happens in its order. */
  async function turn(baseUrl: string, at: string[], until?: () => boolean): Promise<string> {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-sent-")));
    temps.push(home);
    const paths = botPaths(home, "luna");
    mkdirSync(paths.scratch, { recursive: true });
    const secrets = new FileSecretStore(join(home, "secrets.json"));
    await writeCredentialMaterial(secrets, MOSS_CREDENTIAL_INVENTORY.find((x) => x.provider === "anthropic")!.secretName, { kind: "api-key", key: "sent-dummy-key" });
    const provider = botProviderFill({ home, broker: createHostCredentialBroker({ secrets, keychainService: keychainService(undefined, home) }), secrets, settings: () => ({ providers: { anthropic: { baseUrl } } }) as never, modelPlugins: () => undefined });
    const bot = { id: "luna", name: "Luna", instructions: "You are Luna.", model: "anthropic/claude-sonnet-5-5", modelFrom: "user", userLayer: [] };
    const ctx = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths, caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false } as never;
    const noted = ((args: Parameters<typeof query>[0]) => {
      const q = query(args), next = q.next.bind(q);
      q.next = async () => { const r = await next(); const m = r.value as { type?: string; subtype?: string } | undefined; if (m?.subtype === "request_sent") at.push("the runtime says it"); return r; };
      return q;
    }) as never;
    const driver = new BotSessionDriver(ctx, { home, spawn, provider, query: noted, sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {}, canUseTool: () => async () => ({ behavior: "deny", message: "no" }) } as never);
    const stop = new AbortController();
    try {
      const end = driver.turn({ from: "user", text: "hello", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never,
        { origin: "user", signal: stop.signal, onFold: () => () => {}, record: () => {}, inputsSent: (which: readonly number[]) => at.push(`went out ${which.join()}`) } as never);
      if (until !== undefined) {
        for (const over = Date.now() + 30_000; !until() && Date.now() < over;) await Bun.sleep(20);
        stop.abort();
      }
      return (await end).reason;
    } finally {
      await driver.stop();
    }
  }

  test("once the provider answers it, and not while it is only on its way", async () => {
    const at: string[] = [];
    const server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as { stream?: boolean };
        if (!new URL(req.url).pathname.endsWith("/messages") || body.stream !== true) return new Response("{}", { status: 404 });
        await Bun.sleep(400);
        at.push("the provider answers");
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          async start(c) {
            const send = (type: string, data: object) => c.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
            send("message_start", { message: { id: "msg_1", type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], usage: { input_tokens: 5, output_tokens: 1 } } });
            await Bun.sleep(600);
            at.push("its first word");
            send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
            send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Hi." } });
            send("content_block_stop", { index: 0 });
            send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } });
            send("message_stop", {});
            c.close();
          },
        }), { headers: { "content-type": "text/event-stream" } });
      },
    });
    try {
      expect(await turn(`http://127.0.0.1:${server.port}`, at)).toBe("end_turn");
    } finally { server.stop(true); }
    expect(at).toEqual(at.includes("the runtime says it")
      ? ["the provider answers", "the runtime says it", "went out 1", "its first word"]
      : ["the provider answers", "its first word", "went out 1"]);
  }, 60_000);

  test("never where nothing answers", async () => {
    const at: string[] = [];
    let tries = 0;
    // It takes the connection and ends it without a word.
    const server = Bun.listen({ port: 0, hostname: "127.0.0.1", socket: { open() {}, data(s) { tries++; s.end(); } } });
    try {
      await turn(`http://127.0.0.1:${server.port}`, at, () => tries >= 2);
    } finally { server.stop(true); }
    expect(tries).toBeGreaterThanOrEqual(2);
    expect(at).toEqual([]);
  }, 60_000);
});
