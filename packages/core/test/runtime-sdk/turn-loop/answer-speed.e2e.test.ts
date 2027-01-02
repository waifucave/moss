// How fast a bot's model answers, measured in the real driver over the embedded runtime and its Anthropic adapter: the server sends its words at
// known times, asks for a tool in between, and refuses the first try, and the measured answers are those of the stream alone.
import { afterAll, expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { sessionMeter, unseenThinking, type AnswerSpeed } from "../../../src/usage/answer-speed";
import { describeWithEmbeddedRuntime } from "../../helpers/embedded-runtime";

const temps: string[] = [];
afterAll(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describeWithEmbeddedRuntime("how fast a bot's model answers", (spawn) => {
  test("two requests with a tool between them: each one's own speed and wait, whatever the tool and the failed try took", async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-speed-")));
    temps.push(home);
    const paths = botPaths(home, "luna");
    mkdirSync(paths.scratch, { recursive: true });
    writeFileSync(join(paths.scratch, "first.txt"), "spring");
    let tries = 0;
    const server = Bun.serve({
      port: 0, hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as { stream?: boolean };
        if (!new URL(req.url).pathname.endsWith("/messages") || body.stream !== true) return new Response("{}", { status: 404 });
        const n = ++tries;
        if (n === 1) return Response.json({ type: "error", error: { type: "overloaded_error", message: "busy" } }, { status: 529, headers: { "retry-after": "1" } });
        const encoder = new TextEncoder();
        return new Response(new ReadableStream({
          async start(c) {
            const send = (type: string, data: object) => c.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`));
            await Bun.sleep(300);
            send("message_start", { message: { id: `msg_${n}`, type: "message", role: "assistant", model: "claude-sonnet-5-5", content: [], usage: { input_tokens: 5, output_tokens: 1 } } });
            send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
            for (let i = 0; i < 6; i++) {
              if (i > 0) await Bun.sleep(200);
              send("content_block_delta", { index: 0, delta: { type: "text_delta", text: "words " } });
            }
            send("content_block_stop", { index: 0 });
            if (n === 2) {
              send("content_block_start", { index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "Read", input: {} } });
              send("content_block_delta", { index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ file_path: join(paths.scratch, "first.txt") }) } });
              send("content_block_stop", { index: 1 });
            }
            send("message_delta", { delta: { stop_reason: n === 2 ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } });
            send("message_stop", {});
            c.close();
          },
        }), { headers: { "content-type": "text/event-stream" } });
      },
    });
    const secrets = new FileSecretStore(join(home, "secrets.json"));
    await writeCredentialMaterial(secrets, MOSS_CREDENTIAL_INVENTORY.find((x) => x.provider === "anthropic")!.secretName, { kind: "api-key", key: "speed-dummy-key" });
    const provider = botProviderFill({ home, broker: createHostCredentialBroker({ secrets, keychainService: keychainService(undefined, home) }), secrets, settings: () => ({ providers: { anthropic: { baseUrl: `http://127.0.0.1:${server.port}` } } }) as never, modelPlugins: () => undefined });
    const model = "anthropic/claude-sonnet-5-5";
    const bot = { id: "luna", name: "Luna", instructions: "You are Luna.", model, modelFrom: "user", userLayer: [] };
    const ctx = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths, caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false } as never;
    const recorded: Record<string, unknown>[] = [];
    const writes: AnswerSpeed[][] = [];
    const driver = new BotSessionDriver(ctx, {
      home, spawn, provider, sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {},
      // The person takes a second and a half over the tool's card.
      canUseTool: () => async (_n: string, input: unknown) => { await Bun.sleep(1_500); return { behavior: "allow", updatedInput: input as Record<string, unknown> }; },
      meter: sessionMeter({ view: () => ({ bot: "luna" }), ledger: () => ({ answered: (a) => { writes.push([...a]); } }) }),
    } as never);
    try {
      const end = await driver.turn({ from: "user", text: "hello", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: (e: Record<string, unknown>) => { if (e.type === "turn_usage") recorded.push(e); } } as never);
      expect(end.reason).toBe("end_turn");
    } finally {
      await driver.stop();
      server.stop(true);
    }
    expect(tries).toBe(3);
    // A key is billed by use: the runtime's own price for the turn, both requests together.
    expect(recorded).toMatchObject([{ model, inputTokens: 10, outputTokens: 200 }]);
    expect(recorded[0]!.costUsd as number).toBeGreaterThan(0);
    expect(recorded[0]).not.toHaveProperty("reportedUsd");
    // Handed over once, at the turn's end.
    expect(writes.length).toBe(1);
    expect(writes[0]!.map((a) => a.model)).toEqual([model, model]);
    for (const a of writes[0]!) {
      // A hundred tokens in the second between the first word and the last; a busy machine makes it slower, never faster than that by much.
      expect(a.tokensPerSecond!).toBeGreaterThan(40);
      expect(a.tokensPerSecond!).toBeLessThan(125);
      expect(a.firstWordMs!).toBeGreaterThan(250);
      expect(a.firstWordMs!).toBeLessThan(1_300);
    }
  }, 60_000);

  test("a Gemini model: with an effort the runtime asks for its thoughts, and their time counts with their tokens; without one only the answer's own tokens count", async () => {
    for (const effort of ["medium", undefined]) {
      const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-speed-google-")));
      temps.push(home);
      const asked: boolean[] = [];
      const server = Bun.serve({
        port: 0, hostname: "127.0.0.1",
        async fetch(req) {
          const body = (await req.json()) as { generationConfig?: { thinkingConfig?: { includeThoughts?: boolean } } };
          if (!new URL(req.url).pathname.includes(":streamGenerateContent")) return new Response("{}", { status: 404 });
          const thoughts = body.generationConfig?.thinkingConfig?.includeThoughts === true;
          asked.push(thoughts);
          const encoder = new TextEncoder();
          return new Response(new ReadableStream({
            async start(c) {
              const send = (parts: object[], over: object = {}, usage: object = {}) => c.enqueue(encoder.encode(`data: ${JSON.stringify({ candidates: [{ index: 0, content: { role: "model", parts }, ...over }], ...usage })}\n\n`));
              if (thoughts) send([{ text: "Thinking it over.", thought: true }]);
              await Bun.sleep(500);
              for (let i = 0; i < 3; i++) { send([{ text: "words " }]); await Bun.sleep(250); }
              send([{ text: "end" }], { finishReason: "STOP" }, { usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 50, thoughtsTokenCount: 75, totalTokenCount: 130 } });
              c.close();
            },
          }), { headers: { "content-type": "text/event-stream" } });
        },
      });
      const secrets = new FileSecretStore(join(home, "secrets.json"));
      await writeCredentialMaterial(secrets, MOSS_CREDENTIAL_INVENTORY.find((x) => x.provider === "google")!.secretName, { kind: "api-key", key: "speed-dummy-key" });
      const provider = botProviderFill({ home, broker: createHostCredentialBroker({ secrets, keychainService: keychainService(undefined, home) }), secrets, settings: () => ({ providers: { google: { baseUrl: `http://127.0.0.1:${server.port}` } } }) as never, modelPlugins: () => undefined });
      const model = "google/gemini-3.5-flash";
      const bot = { id: "luna", name: "Luna", instructions: "You are Luna.", model, ...(effort === undefined ? {} : { effort }), modelFrom: "user", userLayer: [] };
      const ctx = { bot, botId: "luna", sessionId: "b_luna", kind: "bot", computer: "Studio", paths: botPaths(home, "luna"), caller: { kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }, current: () => bot, memoryBlock: () => "", mayAct: () => true, whenMayAct: async () => {}, cacheCold: () => false } as never;
      const answers: AnswerSpeed[] = [];
      const driver = new BotSessionDriver(ctx, {
        home, spawn, provider, sandbox: () => ({ enabled: false }), stopGraceMs: 5_000, log: () => {}, canUseTool: () => async (_n: string, input: unknown) => ({ behavior: "allow", updatedInput: input as Record<string, unknown> }),
        meter: sessionMeter({ view: () => ({ bot: "luna" }), ledger: () => ({ answered: (a) => { answers.push(...a); } }), unseenThinking: (m) => unseenThinking(loadCatalog(), m) }),
      } as never);
      try {
        const end = await driver.turn({ from: "user", text: "hello", device: "d_1", sentAt: Date.now(), clientMessageId: "m1" } as never, { origin: "user", signal: new AbortController().signal, onFold: () => () => {}, record: () => {} } as never);
        expect(end.reason).toBe("end_turn");
      } finally {
        await driver.stop();
        server.stop(true);
      }
      expect(asked).toEqual([effort !== undefined]);
      expect(answers.map((a) => a.model)).toEqual([model]);
      if (effort === undefined) {
        // The thoughts weren't seen, and Google says how many they were: the 50 tokens of the answer in three quarters of a second.
        expect(answers[0]!.tokensPerSecond!).toBeGreaterThan(30);
        expect(answers[0]!.tokensPerSecond!).toBeLessThan(80);
      } else {
        // 125 tokens in a second and a quarter, thoughts included.
        expect(answers[0]!.tokensPerSecond!).toBeGreaterThan(45);
        expect(answers[0]!.tokensPerSecond!).toBeLessThan(125);
      }
    }
  }, 60_000);
});
