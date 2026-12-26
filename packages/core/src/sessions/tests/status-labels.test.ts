import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeClock, flush } from "../../contracts/fakes/clock";
import { FakeSessionDriver } from "../../contracts/fakes/session-host";
import { DurableSessionHost } from "../durable-host";
import { StatusLabels, STATUS_LABELS_PER_HOUR } from "../status-labels";

function world(write: (text: string) => Promise<string>, backend = "moss-code") {
  const clock = new FakeClock(), id = "s_one", driver = new FakeSessionDriver();
  const host = new DurableSessionHost({ clock, home: mkdtempSync(join(tmpdir(), "status-labels-")), computer: "Studio" });
  host.open({ id, computer: "Studio", kind: "coding", backend, model: "openai/gpt-6" }, driver);
  const requests: (string | undefined)[] = [];
  const labels = new StatusLabels(host, (model) => ({ write: async (_, text) => { requests.push(model); return write(text); } }), () => clock.now());
  let n = 0;
  const turn = async (text: string) => {
    await host.sendUser(id, { device: "phone0000000000000", sentAt: clock.now(), text: "go", clientMessageId: `msg-${++n}` });
    await flush();
    driver.end({ text });
    await flush();
  };
  return { id, host, labels, requests, turn, clock, label: () => host.get(id)?.label, close: async () => { labels.close(); await host.close(); } };
}

test("the switch starts off, a short status groups the row without changing its saved label, and the person's choice wins", async () => {
  const w = world(async (text) => text.endsWith("done") ? "Done" : text);
  try {
    await w.turn("done");
    expect(w.requests).toEqual([]);
    w.labels.enable(true);
    await w.turn("all done");
    expect(w.requests).toEqual(["openai/gpt-6"]);
    expect(w.label()).toBe("Done");
    expect(w.host.handedMeta(w.id).label).toBeUndefined();
    expect(w.host.told(w.id).label).toBeUndefined();
    await w.turn("a conversation cannot become a label");
    expect(w.label()).toBeUndefined();
    w.host.organize(w.id, { label: "Mine" });
    await w.turn("done");
    w.labels.enable(false);
    expect(w.label()).toBe("Mine");
    expect(w.requests).toHaveLength(2);
  } finally { await w.close(); }
});

test("an answer still on the way when labels are turned off never comes back, and outside sessions send nothing", async () => {
  let release!: (text: string) => void;
  const w = world(() => new Promise((resolve) => { release = resolve; }));
  const other = world(async () => "Done", "outside");
  try {
    w.labels.enable(true);
    await w.turn("first");
    w.labels.enable(false);
    w.labels.enable(true);
    release("Blocked");
    await flush();
    expect(w.label()).toBeUndefined();
    other.labels.enable(true);
    await other.turn("words");
    expect(other.requests).toEqual([]);
  } finally { await w.close(); await other.close(); }
});

test("a later turn and a person's label both take precedence over a delayed answer", async () => {
  const pending: ((text: string) => void)[] = [];
  const w = world(() => new Promise((resolve) => pending.push(resolve)));
  try {
    w.labels.enable(true);
    await w.turn("first");
    await w.turn("second");
    pending.shift()!("Done");
    await flush();
    expect(w.label()).toBeUndefined();
    w.host.organize(w.id, { label: "Mine" });
    pending.shift()!("Needs input");
    await flush();
    expect(w.label()).toBe("Mine");
  } finally { await w.close(); }
});

test("the hourly budget counts failed calls and opens again after an hour", async () => {
  const w = world(async () => { throw new Error("busy"); });
  try {
    w.labels.enable(true);
    for (let n = 0; n <= STATUS_LABELS_PER_HOUR; n++) await w.turn("done");
    expect(w.requests).toHaveLength(STATUS_LABELS_PER_HOUR);
    w.clock.advance(3_600_000);
    await w.turn("done");
    expect(w.requests).toHaveLength(STATUS_LABELS_PER_HOUR + 1);
    expect(w.label()).toBeUndefined();
  } finally { await w.close(); }
});
