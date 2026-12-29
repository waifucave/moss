// Why MOSS can't reach its engine, in the words the window shows: said in the window's language, with what helps, and with no code from the wire.
import { afterEach, expect, test } from "bun:test";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { MOSS_ERR } from "@waifucave/moss-protocol";
import { RpcCallError } from "../src/main/client";
import { EngineConnection, helloRefusal, type ConnectionState } from "../src/main/connection";
import { MossEngine } from "../src/main/engine";
import ja from "../src/window/locales/ja.json";

afterEach(() => setWindowStrings({ lang: "en", strings: {} }));
const reason = (s: ConnectionState): string => ("reason" in s ? s.reason : "");
const refusals = () => [
  helloRefusal(new RpcCallError(MOSS_ERR.SURFACE_REFUSED, "refused", { reason: "older-copy" })),
  helloRefusal(new RpcCallError(MOSS_ERR.SURFACE_REFUSED, "refused", { reason: "program-mismatch" })),
  helloRefusal(new RpcCallError(-32000, "boom from the wire")),
].map(reason);

test("a refused start says what helps in English, and in Japanese in a Japanese window", () => {
  expect(refusals()).toEqual(["A newer copy of MOSS is open.", "MOSS couldn't confirm this copy of itself. Install MOSS again.", "MOSS couldn't connect. Quit it and open it again."]);
  setWindowStrings({ lang: "ja", strings: ja.strings as never });
  for (const said of refusals()) expect(said).toMatch(/[ぁ-ん]/);
});

test("an engine that answers before it is ready for MOSS is said to be still starting", async () => {
  setWindowStrings({ lang: "ja", strings: ja.strings as never });
  const heard: string[] = [];
  const c: EngineConnection = new EngineConnection({
    endpoint: "/nowhere", token: () => undefined, release: "1.0.0", pid: 1,
    dial: async () => ({ close() {} }) as never, sleep: async () => c.stop(),
    onState: (s) => { if (s.kind === "unavailable") heard.push(s.reason); },
  });
  await c.start();
  await c.loop;
  expect(heard).toEqual(["MOSSはまだ起動中です。少しお待ちください。"]);
});

test("a key that couldn't be kept is said to be copied again, with nothing of what was typed", async () => {
  const engine = new MossEngine({} as never);
  (engine as unknown as { client: unknown }).client = { request: async () => { throw new RpcCallError(-32602, "plugin.auth.signIn: the key contains a character"); } };
  const typed = await engine.signIn("moss/model-keyed", 0, "half\u200bkey");
  expect(typed).toEqual({ ok: false, why: "MOSS couldn't save this key. Copy the whole key again and paste it here." });
});
