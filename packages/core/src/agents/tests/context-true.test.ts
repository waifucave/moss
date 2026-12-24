// What the context card of MOSS's own coding agent says, with the real runtime and its Anthropic adapter against the acceptance run's model server,
// which counts each request by its size (`ACCEPTANCE-COUNTED`): the parts add up, a large result is counted once and nothing jumps after it, a session
// taken up again says what it holds, and making the conversation short, on the person's word and at the size they chose, really makes it small.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { query as sdkQuery } from "@waifucave/clover-agent-sdk";
import type { SessionContextFill } from "@waifucave/moss-protocol";
import { startFakeAnthropic, type FakeProvider } from "../../../../../scripts/acceptance/fake-anthropic";
import { describeWithEmbeddedRuntime } from "../../../test/helpers/embedded-runtime";
import { writeCredentialMaterial } from "../../auth/credential-material";
import { FileSecretStore } from "../../auth/secret-store";
import { keychainService } from "../../profile";
import { createHostCredentialBroker } from "../../runtime-sdk/host-credentials";
import { MOSS_CREDENTIAL_INVENTORY } from "../../runtime-sdk/keychain";
import { embeddedSessionOptions } from "../../runtime-sdk/turn-loop/embedded-session";
import { botProviderFill } from "../../runtime-sdk/turn-loop/provider-fill";
import { keptContext } from "../../sessions/context-kept";
import type { DurableSessionHost } from "../../sessions/durable-host";
import { botChildFor } from "../bot-child";
import { MOSS_CODE_ID, MossCodeBackend } from "../moss-code/backend";
import { waitFor, World } from "./world";

setDefaultTimeout(120_000);

const KEY = "context-dummy-key";
const MODEL = "anthropic/claude-haiku-4-5";
const WINDOW = 200_000;
const PLAIN = "ACCEPTANCE-COUNTED ACCEPTANCE-REPLY";
/** About `tokens` of words, as the model server counts them. */
const words = (tokens: number): string => "a word or two ".repeat(Math.ceil((tokens * 4) / 14));
const sum = (f: SessionContextFill): number => Object.values(f.parts).reduce((n, x) => n + x, 0);

let world: World | undefined;
let fake: FakeProvider | undefined;
afterEach(async () => {
  await world?.close();
  fake?.close();
  world = fake = undefined;
});

describeWithEmbeddedRuntime("the context card's numbers, from the real runtime", (spawn) => {
  /** `catalog`: the window the catalog gives a model; `own`: the session has a model of its own, or goes by the default. */
  async function session({ catalog = () => WINDOW, own = true, prompt = PLAIN }: { catalog?: (model: string) => number | undefined; own?: boolean; prompt?: string } = {}) {
    let w!: World;
    const server = fake = startFakeAnthropic({ key: KEY, writePath: "/nowhere", writeContent: "x", slowHoldMs: 2_000 });
    let provider: ReturnType<typeof botProviderFill>;
    w = world = new World({
      durableHost: true, contextWindowOf: catalog,
      extraBackends: (wire, self) => {
        const secrets = new FileSecretStore(join(self.mossHome, "secrets.json"));
        provider = botProviderFill({
          home: self.mossHome, secrets, broker: createHostCredentialBroker({ secrets, keychainService: keychainService(undefined, self.mossHome) }),
          settings: () => ({ providers: { anthropic: { baseUrl: server.url } } }) as never, modelPlugins: () => undefined,
        });
        return [new MossCodeBackend({
          clock: { now: () => Date.now() } as never, wire, defaultModel: () => MODEL, sandboxReady: () => true, pause: { mayAct: () => true }, query: sdkQuery,
          botChild: botChildFor({ mossHome: self.mossHome, userHome: self.userHome, pathFolders: () => [] }),
          baseOptions: (x) => embeddedSessionOptions({ home: self.mossHome, spawn }, x),
          fillProvider: (model, options) => provider(model, options),
        })];
      },
    });
    await writeCredentialMaterial(new FileSecretStore(join(w.mossHome, "secrets.json")), MOSS_CREDENTIAL_INVENTORY.find((x) => x.provider === "anthropic")!.secretName, { kind: "api-key", key: KEY });
    const { sessionId } = await w.manager.start({
      caller: { kind: "user", device: "d_user", clientMessageId: crypto.randomUUID() }, backend: MOSS_CODE_ID, root: "home/Studio/project1", prompt, ...(own ? { model: MODEL } : {}),
    });
    const ends = () => w.host.history(sessionId).flatMap((r) => (r.type === "turn_ended" ? [r.end.reason] : []));
    const send = (text: string) => w.host.sendUser(sessionId, { text, device: "d_user", clientMessageId: crypto.randomUUID(), sentAt: w.clock.now() });
    const ended = (n: number, what: string) => waitFor(() => ends().length === n && w.host.get(sessionId)?.status === "idle", what, 60_000);
    const say = async (text: string) => { const n = ends().length + 1; await send(text); await ended(n, text.slice(0, 60)); };
    if (prompt !== "") await ended(1, "the first turn");
    const fill = () => keptContext(w.mossHome, sessionId)!.fill;
    const places = async () => (await w.manager.offers(sessionId)).compactAt;
    return { w, sessionId, say, send, ends, ended, fill, places, host: w.host as unknown as DurableSessionHost };
  }

  const whole = (f: SessionContextFill): void => { expect(sum(f)).toBe(f.tokens); expect(Math.min(...Object.values(f.parts))).toBeGreaterThanOrEqual(0); };

  test("the parts add up to what the model server counted; a large result is in it once its turn ends, and the next turn adds no more than itself", async () => {
    const s = await session();
    const first = s.fill();
    whole(first);
    expect(first).toMatchObject({ window: WINDOW, measured: true });
    expect(first.parts.systemPrompt).toBeGreaterThan(500);
    expect(first.parts.systemTools).toBeGreaterThan(500);
    writeFileSync(join(s.w.project, "big.txt"), Array.from({ length: 1500 }, (_, i) => `${i} ${words(12)}`).join("\n"));
    await s.say(`ACCEPTANCE-COUNTED ACCEPTANCE-READ ${join(s.w.project, "big.txt")}`);
    const read = s.fill();
    whole(read);
    expect(read.tokens - first.tokens).toBeGreaterThan(15_000);
    await s.say(PLAIN);
    const next = s.fill();
    whole(next);
    expect(next.tokens - read.tokens).toBeGreaterThan(0);
    expect(next.tokens - read.tokens).toBeLessThan(500);
    // It all went to what was said and read: the other parts are as they were, to the fit of the count.
    for (const part of ["systemPrompt", "systemTools", "mcpTools"] as const) expect(Math.abs(next.parts[part] - first.parts[part]) / first.parts[part]).toBeLessThan(0.1);
  });

  test("the person makes it short at rest, after a stop too, and while a turn runs: the number is small right after, and it was a fair estimate", async () => {
    const s = await session();
    const grow = async (what: string) => {
      for (let i = 0; i < 4; i++) await s.say(`${words(6_000)} ${PLAIN} ${what}${i}`);
      // The last exchanges are kept as they are: short ones here.
      for (let i = 0; i < 5; i++) await s.say(`${PLAIN} ${what} ${i}`);
    };
    const short = async () => {
      const made = s.fill();
      whole(made);
      expect([made.measured, made.tokens < 10_000]).toEqual([false, true]);
      await s.say(PLAIN);
      expect(s.fill().measured).toBe(true);
      expect(Math.abs(s.fill().tokens - made.tokens) / made.tokens).toBeLessThan(0.25);
    };
    await grow("a");
    expect(s.fill().tokens).toBeGreaterThan(25_000);
    expect(await s.host.compact(s.sessionId, "user")).toBe("compacted");
    await short();

    await grow("b");
    const before = s.fill();
    await s.w.host.stop(s.sessionId);
    expect(s.fill()).toEqual(before);
    expect(await s.host.compact(s.sessionId, "user")).toBe("compacted");
    await short();

    await grow("c");
    const turns = s.ends().length;
    await s.send("ACCEPTANCE-COUNTED ACCEPTANCE-SLOW");
    await waitFor(() => fake!.requests.at(-1)?.answered === "slow", "a turn that goes on");
    const asked = s.host.compact(s.sessionId, "user");
    expect([s.host.compactingOf(s.sessionId), s.ends().length]).toEqual(["waits", turns]);
    expect(await asked).toBe("compacted");
    expect([s.host.compactingOf(s.sessionId), s.ends().slice(turns)]).toEqual([undefined, ["end_turn"]]);
    await short();
  });

  test("a session has its sizes whatever its model is called: from the catalog before its first turn, on the default model too, and from what the runtime said after one", async () => {
    // The default model, known to the catalog: nothing was said yet.
    const waiting = await session({ own: false, prompt: "", catalog: (m) => (m === MODEL ? WINDOW : undefined) });
    expect((await waiting.places())?.sizes.map((p) => p.limit)).toEqual([200_000, 150_000, 120_000, 100_000, 80_000]);
    expect(waiting.w.manager.compactPlace(waiting.sessionId)).toEqual((await waiting.places())!.auto);
    await waiting.w.close();
    fake!.close();

    // A model the catalog has under another name.
    const s = await session({ own: false, catalog: () => undefined });
    expect(s.fill()).toMatchObject({ model: MODEL, window: WINDOW });
    expect([s.w.manager.windowOf(s.sessionId), (await s.places())?.auto.limit]).toEqual([WINDOW, WINDOW]);
    await s.w.manager.setCompactAt(s.sessionId, 80_000);
    expect(s.w.manager.compactPlace(s.sessionId)).toEqual({ limit: 80_000, room: 13_334 });
    // It says it of that model alone: another one's window is not known before that one ran.
    await s.w.manager.setModel(s.sessionId, "anthropic/claude-haiku-5-5");
    expect([s.w.manager.windowOf(s.sessionId), await s.places()]).toEqual([undefined, undefined]);
    await s.w.manager.setModel(s.sessionId, MODEL);

    // Stopped, the session is the person's to go on with: its card and its size stay.
    await s.w.host.stop(s.sessionId);
    const rest = await s.w.manager.offers(s.sessionId);
    expect([rest.compacts, rest.compactAt?.size]).toEqual([true, 80_000]);
    await s.w.manager.setCompactAt(s.sessionId, 100_000);
    expect(s.w.manager.compactPlace(s.sessionId)?.limit).toBe(100_000);
    await s.say(PLAIN);
    expect((await s.places())?.size).toBe(100_000);
  });

  test("at the size the person chose it is made short by itself: not before, and no request is larger than that size", async () => {
    const s = await session();
    await s.w.manager.setCompactAt(s.sessionId, 80_000);
    const { limit, room } = s.w.manager.compactPlace(s.sessionId)!;
    expect([limit, room]).toEqual([80_000, 13_334]);
    const from = fake!.requests.length, sizes: number[] = [];
    while (sizes.length < 14 && (sizes.length < 2 || sizes.at(-1)! > sizes.at(-2)!)) { await s.say(`${words(5_000)} ${PLAIN} ${sizes.length}`); sizes.push(s.fill().tokens); }
    const most = Math.max(...sizes);
    expect(sizes.at(-1)).toBeLessThan(most / 1.5);
    // It grew past the room's edge, and the next turn began with it made short.
    expect(most).toBeGreaterThanOrEqual(limit - room);
    expect(sizes.at(-3)).toBeLessThan(limit - room);
    const asked = fake!.requests.slice(from).filter((r) => r.lastUserText.includes("ACCEPTANCE-COUNTED"));
    expect(Math.max(...asked.map((r) => Math.ceil(JSON.stringify((r.body as { messages: unknown }).messages).length / 4)))).toBeLessThan(limit);
    whole(s.fill());
  });
});
