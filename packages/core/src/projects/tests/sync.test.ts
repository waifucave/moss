// The projects' own signed record stream (projects/sync.ts), on the real record stream over the in-memory link network.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROJECT_INSTRUCTIONS_MAX, type ProjectRecord } from "@waifucave/moss-protocol";
import { SystemClock } from "../../clock/system-clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { makeLinkCluster } from "../../links/testing";
import { projectsPath, ProjectStore } from "../store";
import { projectRecordSource, startProjectSync } from "../sync";

setDefaultTimeout(30_000);
const temps: string[] = [];
const stops: (() => unknown)[] = [];
afterEach(async () => { for (const s of stops.splice(0).reverse()) await s(); });
afterAll(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "moss-projects-")); temps.push(d); return d; };
const until = async (ok: () => boolean) => { const end = Date.now() + 8_000; while (!ok()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(10); } };
const shop: ProjectRecord = { name: "Shop", computer: "Studio", root: "home/Studio/shop", backend: "moss-code", createdAt: 1, updatedAt: 1 };

test("the project stream carries a new colour and field through an edit, with an unfamiliar neighbour left alone", async () => {
  const path = projectsPath(tmp()), id = "agent_projectone", next = { newKind: [1, 2] };
  await Bun.write(path, JSON.stringify({ next }));
  const store = new ProjectStore(path), source = projectRecordSource(store);
  const value = { colour: "saffron", custom: true, ...shop };
  const text = JSON.stringify(value), decoded = source.decode(text, id)!;
  expect(source.encode(decoded)).toBe(text);
  await source.apply(id, decoded, { writer: "a", via: "a" });
  expect(store.get(id)).toEqual(shop);
  store.edit(id, { name: "Shop again" }, 3);
  const again = new ProjectStore(path);
  expect(again.read(id)).toEqual({ ...value, name: "Shop again", updatedAt: 3 });
  expect((await Bun.file(path).json()).next).toEqual(next);
});

test("a project written on one environment is on the other, an edit there comes back, and a removal goes along", async () => {
  const clock = new SystemClock();
  const cluster = await makeLinkCluster(["Studio", "Laptop"], { clock, pairAll: true });
  stops.push(() => cluster.close());
  let now = Date.UTC(2026, 11, 15, 12);
  const on = async (name: string) => {
    const d = cluster.devices.get(name)!, home = tmp(), store = new ProjectStore(projectsPath(home));
    const sync = await startProjectSync({ store, stream: { home, self: d.id, key: d.key, store: new MemorySecretStore(), transport: d.transport, registry: d.registry, now: () => (now += 1_000), log: () => {} } });
    stops.push(() => sync.stop());
    return { d, store };
  };
  const a = await on("Studio"), b = await on("Laptop");
  a.store.put("agent_projectone", shop);
  await a.d.transport.connect(b.d.id);
  await until(() => b.store.get("agent_projectone")?.name === "Shop");
  // The longest instructions a person may write go too.
  b.store.edit("agent_projectone", { instructions: "\u00e5".repeat(PROJECT_INSTRUCTIONS_MAX), pinned: true }, 2);
  await until(() => a.store.get("agent_projectone")?.pinned === true);
  expect(a.store.get("agent_projectone")?.instructions?.length).toBe(PROJECT_INSTRUCTIONS_MAX);
  a.store.put("agent_projectone", undefined);
  await until(() => b.store.get("agent_projectone") === undefined);
});

test("a record that isn't one is not taken, and an unreadable file never counts as every project gone", async () => {
  const path = projectsPath(tmp()), store = new ProjectStore(path), source = projectRecordSource(store);
  store.put("agent_projectone", shop);
  expect(source.decode(JSON.stringify({ name: "x" }), "agent_projectone")).toBeUndefined();
  expect(source.accepts!("../x")).toBe(false);
  await Bun.write(path, "{");
  expect(() => projectRecordSource(new ProjectStore(path)).list()).toThrow();
});
