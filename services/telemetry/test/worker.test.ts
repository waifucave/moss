import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { Telemetry } from "../../../packages/core/src/telemetry";
import worker from "../src/index";
import { cleanBatch, maxBytes, maxRows } from "../../shared/telemetry";
import { catalogModels } from "../../shared/telemetry-models";

function fixture() {
  const db = new Database(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const SUMS = {
    prepare: (sql: string) => ({
      run: () => db.run(sql),
      bind: (metric: string, count: number) => () => db.run(sql, [metric, count]),
    }),
    batch: (writes: (() => void)[]) => writes.forEach(f => f()),
  };
  const env = { SUMS, RATE: { limit: async () => ({ success: true }) } };
  const post = (body: string) => worker.fetch(new Request("https://example.invalid/v1/counts", {
    method: "POST", headers: { "content-type": "application/json" }, body,
  }), env as unknown as Parameters<typeof worker.fetch>[1]);
  return { db, env, post };
}

test("the app's preview, posted body and stored dimensions agree for all four choices", async () => {
  const { db, post } = fixture();
  let body: string | undefined, status: number | undefined;
  const client = new Telemetry({ url: "https://example.invalid", save() {}, maySend: async () => true,
    send: async (_, init) => {
      body = String(init.body);
      const response = await post(body);
      status = response.status;
      return response;
    },
  }, { tools: true, failures: true, startup: true, speed: true });
  try {
    client.start(1200);
    client.failure("engine.links", { code: "EIO", message: "discard" });
    client.tool("Read", false);
    client.answer({ model: "openai/gpt-4.1", tokensPerSecond: 62, firstWordMs: 1400 }, false);
    const preview = client.preview();
    await client.flush();
    expect(status).toBe(204);
    expect(body).toBe(preview);
    const rows = db.query("SELECT metric, total FROM sums").all() as { metric: string; total: number }[];
    expect(rows.length).toBe(4);
    for (const { metric, total } of rows) expect(JSON.parse(preview)).toContainEqual({ ...JSON.parse(metric), count: total });
  } finally { client.stop(); db.close(); }
});

test("unlisted fields disappear before daily sums, and expired sums are removed", async () => {
  const { db, env, post } = fixture();
  try {
    const row = { kind: "tools", tool: "plugin.example", result: "failed", count: 2, extra: "discard" };
    expect((await post(JSON.stringify([row, { ...row, count: -1 }, { ...row, result: 1 }]))).status).toBe(204);
    expect((await post(JSON.stringify([{ ...row, tool: "other" }]))).status).toBe(204);
    db.run("INSERT INTO sums VALUES (date('now', '-30 days'), 'old', 1)");
    await worker.scheduled({}, env as unknown as Parameters<typeof worker.scheduled>[1]);
    expect(db.query("SELECT metric,total FROM sums").all()).toEqual([{ metric: '{"kind":"tools","tool":"other","result":"failed"}', total: 4 }]);
  } finally { db.close(); }
});

test("a model that isn't in the list is other in the daily sums, whoever sent it", async () => {
  const { db, post } = fixture();
  try {
    const row = { kind: "speed", tokensPerSecond: "60 to under 100", firstWord: "1 to under 3s", count: 1 };
    expect((await post(JSON.stringify([
      { ...row, provider: "http://10.0.0.5", model: "gpt-4.1" }, { ...row, provider: "ollama-local", model: "family-model" }, { ...row, provider: "openai", model: "ft:company" },
      { ...row, provider: "openai", model: "gpt-4.1", bot: "discard" }, { ...row, provider: "openai", model: "gpt-4.1", tokensPerSecond: "62" }, { ...row, provider: "openai" },
    ]))).status).toBe(204);
    const names = (provider: string, model: string) => JSON.stringify({ kind: "speed", provider, model, tokensPerSecond: row.tokensPerSecond, firstWord: row.firstWord });
    expect(db.query("SELECT metric, total FROM sums ORDER BY total DESC, metric").all()).toEqual([
      { metric: names("other", "other"), total: 2 }, { metric: names("openai", "gpt-4.1"), total: 1 }, { metric: names("openai", "other"), total: 1 },
    ]);
  } finally { db.close(); }
});

test("the fullest batch the engine can hold fits the size limit", () => {
  const longest = Object.entries(catalogModels).flatMap(([provider, ids]) => ids.split(" ").map(model => ({ provider, model }))).sort((a, b) => (b.provider + b.model).length - (a.provider + a.model).length)[0]!;
  const rows = Array(maxRows).fill({ kind: "speed", ...longest, tokensPerSecond: "100 to under 200", firstWord: "3 to under 10s", count: 65535 });
  expect(cleanBatch(rows).length).toBe(maxRows);
  expect(JSON.stringify(cleanBatch(rows)).length).toBeLessThanOrEqual(maxBytes);
});

test("an unreadable store reply means unavailable, not a bad batch", async () => {
  const { db, env, post } = fixture();
  try {
    env.SUMS.batch = () => { throw new SyntaxError("unreadable store reply"); };
    const response = await post(JSON.stringify([{ kind: "startup", range: "under 1s", count: 1 }]));
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("");
  } finally { db.close(); }
});

test("size, row and sender limits apply before storage", async () => {
  const { db, env, post } = fixture();
  try {
    expect((await post(" ".repeat(maxBytes + 1))).status).toBe(413);
    expect((await post(JSON.stringify(Array(maxRows + 1).fill({ kind: "startup", range: "under 1s", count: 1 })))).status).toBe(400);
    expect((await post("bad")).status).toBe(400);
    env.RATE.limit = async () => ({ success: false });
    expect((await post("[]")).status).toBe(429);
    expect(db.query("SELECT * FROM sums").all()).toEqual([]);
  } finally { db.close(); }
});
