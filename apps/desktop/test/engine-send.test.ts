// What reaches the composer when the engine refuses the user's words: an engine refusal with a sentence for the person arrives marked as
// the engine's; the app's own refusals and every other failure do not.
import { describe, expect, test } from "bun:test";
import { ENGINE_SAID, engineSentence, requestUserSend } from "../src/main/ui/engine-send";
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
