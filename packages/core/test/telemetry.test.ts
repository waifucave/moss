import { expect, test } from "bun:test";
import { cleanBatch, cleanRow } from "@waifucave/moss-service-shared/telemetry";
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

test("a switch changed in the settings file by hand holds at once: off drops what was counted, and one left as it is keeps its counts", () => {
  const { t } = fixture();
  t.set("tools", true);
  t.tool("Read", true);
  t.follow({ tools: true });
  expect(t.preview()).not.toBe("[]");
  t.follow({ tools: false, failures: true });
  expect(t.values()).toEqual({ failures: true });
  expect(t.preview()).toBe("[]");
  t.follow(undefined);
  expect(t.values()).toEqual({});
  const absent = new Telemetry({ url: "", save() {}, maySend: async () => true });
  absent.follow({ tools: true });
  expect(absent.values()).toEqual({});
});
