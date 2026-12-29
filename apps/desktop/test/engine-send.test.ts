// What reaches the composer when the engine refuses the user's words: an engine refusal with a sentence for the person arrives marked as
// the engine's; the app's own refusals and every other failure do not.
import { describe, expect, test } from "bun:test";
import { ENGINE_SAID, endTalksWithSleep, engineSentence, requestSendWith, requestTalk, requestUserSend } from "../src/main/ui/engine-send";
import { LayerError } from "../src/main/ui/runtime";
import { RpcCallError } from "../src/main/protocol/client";

const OLDER = "Not delivered: Studio's MOSS is older and can't take a message from another environment; update MOSS on Studio, then send it again";
const OFF = "Not delivered: Studio is off";

/** A client whose `user.send` is refused as the engine answers it (the JSON-RPC code, the sentence, the contract code in `data`). */
const refusing = (code: number, message: string, contract: string) => ({
  request: async <T,>(): Promise<T> => { throw new RpcCallError(code, message, { code: contract }); },
});

async function sendError(client: Parameters<typeof requestUserSend>[0]): Promise<Error> {
  const lines: string[] = [];
  const err = await requestUserSend(client, { to: { session: "s1" }, text: "hello" }, (l) => lines.push(l), () => "RpcCallError").then(() => undefined, (e: unknown) => e as Error);
  expect(err).toBeDefined();
  expect(lines.join("\n")).not.toContain("Studio");
  return err!;
}

describe("the engine's refusal of a send", () => {
  test("an older MOSS on the other environment is passed on as the engine's words", async () => {
    const err = await sendError(refusing(-32600, OLDER, "refused"));
    expect(err).toBeInstanceOf(LayerError);
    expect(err.message).toBe(`${ENGINE_SAID}${OLDER}`);
  });
  test("an archived session preserves the restore instruction for the composer", async () => {
    const words = "This session is archived. Restore it first.";
    const err = await sendError(refusing(-32600, words, "closed"));
    expect(err.message).toBe(`${ENGINE_SAID}${words}`);
  });
  test("an environment that is off is passed on as the engine's words", async () => {
    const err = await sendError(refusing(-32013, OFF, "computer_offline"));
    expect(err.message).toBe(`${ENGINE_SAID}${OFF}`);
  });
  test("a session another environment runs is passed on as the engine's words (send it there)", async () => {
    const ELSEWHERE = "Not delivered: Docs site study notes runs on Studio; send it there.";
    const err = await sendError(refusing(-32600, ELSEWHERE, "not_main"));
    expect(err.message).toBe(`${ENGINE_SAID}${ELSEWHERE}`);
  });
  test("a long sentence is cut, one line, with no control characters", () => {
    const said = engineSentence(new RpcCallError(-32600, `Not\u0007 delivered:\n${"x ".repeat(400)}`, { code: "refused" }));
    expect(said).toBeDefined();
    expect(said!.length).toBeLessThanOrEqual(240);
    expect(said).not.toMatch(/[\u0000-\u001f]/);
  });
  test("an internal failure, an invalid call and a local timeout keep no sentence", () => {
    expect(engineSentence(new RpcCallError(-32603, "something inside broke", { code: "failed" }))).toBeUndefined();
    expect(engineSentence(new RpcCallError(-32602, "bad params", { code: "invalid" }))).toBeUndefined();
    expect(engineSentence(new RpcCallError(-32901, "user.send took longer than 30000 ms"))).toBeUndefined();
    expect(engineSentence(new Error(OFF))).toBeUndefined();
  });
  test("a failure with no sentence is thrown as it is, not as the engine's words", async () => {
    const err = await sendError(refusing(-32603, "something inside broke", "failed"));
    expect(err).toBeInstanceOf(RpcCallError);
    expect(err.message.startsWith(ENGINE_SAID)).toBe(false);
  });
  test("the app's own refusal (no activation) never carries the mark", () => {
    expect(new LayerError("the user's words go only right after their own key press or click").message.startsWith(ENGINE_SAID)).toBe(false);
  });
  test("a send the engine takes answers as it does", async () => {
    const ok = { request: async <T,>(): Promise<T> => ({ seq: 4 }) as T };
    expect(await requestUserSend(ok, {}, () => undefined, () => "x")).toEqual({ seq: 4 });
  });
});

test("a talk goes to the engine as it was asked for; one it refuses says why to the person", async () => {
  const asked: unknown[] = [];
  const ok = { request: async <T,>(method: string, params?: unknown): Promise<T> => { asked.push([method, params]); return { talk: { id: "talk_1" } } as T; } };
  const p = { session: "s1", plugin: "moss/voice", window: "3" };
  expect(await requestTalk<unknown>(ok, p, () => undefined, () => "x")).toEqual({ talk: { id: "talk_1" } });
  expect(asked).toEqual([["talk.open", p]]);
  const lines: string[] = [];
  const said = "This session runs on Studio. For now you can talk with it there only.";
  await expect(requestTalk(refusing(-32000, said, "not_main"), p, (l) => lines.push(l), () => "RpcCallError")).rejects.toThrow(`${ENGINE_SAID}${said}`);
  expect(lines).toEqual(["send: the core refused talk.open (RpcCallError)"]);
});

test("a talk is ended as the computer goes to sleep, and again as it wakes", () => {
  const heard = new Map<string, () => void>();
  let ended = 0;
  endTalksWithSleep({ on: (event, fn) => heard.set(event, fn) }, () => { ended++; });
  heard.get("suspend")!();
  expect(ended).toBe(1);
  heard.get("resume")!();
  expect(ended).toBe(2);
});

describe("files with the user's words to a coding session", () => {
  const files = [{ name: "plan.txt", data: new Uint8Array([1, 2]) }, { name: "big.bin", data: new Uint8Array(3 * 1024 * 1024 + 1) }];
  const engine = (no?: string) => {
    const calls: [string, any][] = [];
    return { calls, request: async <T,>(method: string, p?: any): Promise<T> => {
      calls.push([method, p]);
      if (method === no) throw new RpcCallError(-32600, OFF, { code: "computer_offline" });
      return (method === "session.putFile" ? { upload: p.upload ?? "u1", ...(p.last ? { path: `home/Studio/${p.name ?? "big.bin"}` } : {}) } : method === "session.stageImage" ? { path: "/staged/1.png" } : { seq: 7 }) as T;
    } };
  };

  test("go there a piece at a time, a picture too, and then the words, naming them", async () => {
    const e = engine();
    expect(await requestSendWith(e, "agent_1", "See [File #1]", [{ mediaType: "image/png", data: "AQ==" }], files, () => {}, () => "")).toEqual({ seq: 7 });
    expect(e.calls.map(([m]) => m)).toEqual(["session.stageImage", "session.putFile", "session.putFile", "session.putFile", "session.send"]);
    expect(e.calls.at(-1)![1]).toEqual({ id: "agent_1", message: { text: "See [File #1] [Image #1] [File #2]", clientMessageId: expect.any(String), images: [{ n: 1, path: "/staged/1.png" }], files: [{ n: 1, path: "home/Studio/plan.txt" }, { n: 2, path: "home/Studio/big.bin" }] } });
  });

  test("one that doesn't get there: no words are sent, and the person reads why", async () => {
    const e = engine("session.putFile");
    await expect(requestSendWith(e, "agent_1", "See", [], files, () => {}, () => "RpcCallError")).rejects.toThrow(`${ENGINE_SAID}${OFF}`);
    expect(e.calls.map(([m]) => m)).toEqual(["session.putFile"]);
  });
});
