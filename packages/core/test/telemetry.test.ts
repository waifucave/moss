import { expect, test } from "bun:test";
import { cleanBatch, cleanRow, speedRange } from "@waifucave/moss-service-shared/telemetry";
import { Telemetry, type Preferences } from "../src/telemetry";
import { sessionToolCount, ToolCalls } from "../src/usage/tool-calls";

function fixture(maySend = async () => true) {
  const saved: Preferences = {};
  const sent: string[] = [];
  const t = new Telemetry({ url: "https://example.invalid", maySend, save: (k, on) => { saved[k] = on; },
    send: async (_url, init) => { sent.push(String(init.body)); throw new Error("offline"); } });
  return { t, saved, sent };
}

test("off sends nothing, and a build without an address offers no switch", async () => {
  const { t, sent } = fixture();
  t.start(100);
  t.tool("Read", true);
  t.failure("sync.keys", { code: "EIO" });
  t.answer({ model: "openai/gpt-4.1", tokensPerSecond: 62, firstWordMs: 1400 }, false);
  await t.flush();
  expect(t.preview()).toBe("[]");
  expect(sent).toEqual([]);
  t.stop();
  const absent = new Telemetry({ url: "", save() {}, maySend: async () => true }, { tools: true });
  expect(absent.available).toBe(false);
  expect(absent.values()).toEqual({});
  expect(() => absent.set("tools", true)).toThrow();
});

test("one switch at a time, no send on start, preview equals the body even on a failed delivery", async () => {
  const { t, sent, saved } = fixture();
  t.set("startup", true);
  t.start(2100);
  t.tool("Read", false);
  t.failure("sync.keys", {});
  expect(JSON.parse(t.preview())).toEqual([{ kind: "startup", range: "1 to under 3s", count: 1 }]);
  expect(sent).toEqual([]);
  t.set("tools", true);
  expect(saved).toEqual({ startup: true, tools: true });
  t.tool("Read", true);
  t.tool("Read", true);
  t.tool("Read", false);
  t.set("failures", true);
  t.failure("sync.keys", { code: "unlisted", message: "discard" });
  const preview = t.preview();
  expect(JSON.parse(preview)).toEqual(cleanBatch(JSON.parse(preview)));
  expect(JSON.parse(preview)[1]).toEqual({ kind: "tools", tool: "Read", result: "failed", count: 2 });
  expect(JSON.parse(preview)[3].code).toBe("other");
  expect(preview).not.toContain("discard");
  await t.flush();
  await t.flush();
  expect(sent).toEqual([preview]);
  t.stop();
});

test("an unlisted field is dropped and invalid types, places and versions are discarded", () => {
  const metric = { kind: "failures", place: "engine.parts", code: "EIO", version: "1.2.3", system: "linux", count: 1 } as const;
  expect(cleanRow({ ...metric, extra: true })).toEqual(metric);
  for (const patch of [{ place: "unknown" }, { version: "custom" }, { count: "1" }, { count: 0.1 }, { code: {} }]) {
    expect(cleanRow({ ...metric, ...patch })).toBeUndefined();
  }
});

test("a plugin's tool is other, and a private chat sends nothing", () => {
  const { t } = fixture();
  t.set("tools", true);
  const count = sessionToolCount(id => ({ private: id === "private" }), () => undefined, t.tool);
  const calls = new ToolCalls(() => {}, undefined, (name, failed) => count.result!("ordinary", name, failed));
  calls.start("1", "mcp__plugin__Read");
  calls.end("1", true, "not available");
  count.result!("private", "Read", false);
  expect(JSON.parse(t.preview())).toEqual([{ kind: "tools", tool: "other", result: "failed", count: 1 }]);
});

test("how fast a model answered goes as ranges, and only a model of MOSS's own catalog by its name", () => {
  const { t, saved } = fixture();
  const answer = { tokensPerSecond: 62, firstWordMs: 1400 };
  t.answer({ model: "openai/gpt-4.1", ...answer }, false);
  expect(t.preview()).toBe("[]");
  t.set("speed", true);
  expect(saved).toEqual({ speed: true });
  t.answer({ model: "openai/gpt-4.1", ...answer }, false);
  t.answer({ model: "openai/gpt-4.1", tokensPerSecond: 61, firstWordMs: 1500 }, false);
  // No count of tokens: nothing to say.
  t.answer({ model: "openai/gpt-4.1", firstWordMs: 1500 }, false);
  const row = { kind: "speed", tokensPerSecond: "60 to under 100", firstWord: "1 to under 3s" };
  expect(JSON.parse(t.preview())).toEqual([{ ...row, provider: "openai", model: "gpt-4.1", count: 2 }]);
  t.set("speed", false);
  t.set("speed", true);
  // An own server's model, MOSS's own local one, a provider added by hand, an address, and a known provider at an address of the person's own.
  for (const model of ["ollama-local/family-model", "local/model.gguf", "my-office/secret-model", "http://10.0.0.5/v1"]) t.answer({ model, ...answer }, false);
  t.answer({ model: "openai/gpt-4.1", ...answer }, true);
  expect(JSON.parse(t.preview())).toEqual([{ ...row, provider: "other", model: "other", count: 5 }]);
  // A model the catalog doesn't list, at a provider it does.
  t.set("speed", false);
  t.set("speed", true);
  t.answer({ model: "openai/ft:my-company", ...answer }, false);
  expect(JSON.parse(t.preview())).toEqual([{ ...row, provider: "openai", model: "other", count: 1 }]);
  t.stop();
});

test("the ranges of a speed meet without a gap", () => {
  expect([0.1, 9.9, 10, 30, 60, 100, 199.9, 200, 3000].map(speedRange)).toEqual(["under 10", "under 10", "10 to under 30", "30 to under 60", "60 to under 100", "100 to under 200", "100 to under 200", "200 or more", "200 or more"]);
});

test("turning off deletes the waiting batch even while the network check is running", async () => {
  const { t, sent } = fixture();
  t.set("tools", true);
  t.tool("Read", true);
  const sending = t.flush();
  t.set("tools", false);
  expect(t.preview()).toBe("[]");
  t.set("tools", true);
  await sending;
  expect(sent).toEqual([]);
});

test("a metered or relay link loses the batch", async () => {
  const { t, sent } = fixture(async () => false);
  t.set("tools", true);
  t.tool("Read", false);
  await t.flush();
  expect(t.preview()).toBe("[]");
  expect(sent).toEqual([]);
});
