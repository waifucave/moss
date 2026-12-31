// Who belongs to the person, the main environment and what a plugin was given, while the drive takes its time (../json-file.ts): what is taken back holds
// at once in the running engine, whoever asked is told only once the drive has it, and what the drive refuses is said. Each flush here waits until the
// test ends it; a start on a copy of the home then finds what a power cut at that moment would leave.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { programAnswerKeyStatement } from "@waifucave/moss-protocol";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { pluginGrantMethods, PluginGrants } from "../../fence/plugin-grants";
import { fileWritesSettled, fsWriteIo } from "../../file-writes";
import { DeviceKey } from "../../identity/device-key";
import { toBase64 } from "../../identity/bytes";
import { generateEd25519 } from "../../identity/keys";
import { MainChoice } from "../../lease/main-choice";
import { ProgramKeyTable } from "../../surfaces/program-keys";
import { revokeDevice } from "../account-devices";
import { UNSAVED, watchUnsaved } from "../json-file";
import { FileDeviceRegistry } from "../registry";

const homes: string[] = [];
const temp = (): string => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-h-files-"))); homes.push(d); return d; };
const realFlush = fsWriteIo.flush!;
afterEach(async () => { fsWriteIo.flush = realFlush; await fileWritesSettled(); for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const until = async (what: () => unknown): Promise<void> => { for (let n = 0; !what(); n++) { if (n > 2_000) throw new Error("timed out"); await Bun.sleep(1); } };
/** Time for anything that would go out too early to go out. */
const aWhile = (): Promise<void> => Bun.sleep(25);

function drive() {
  let gate: PromiseWithResolvers<void> | undefined, waits = 0;
  let refuses = false;
  fsWriteIo.flush = async (path, kind) => {
    if (kind === "file" && gate !== undefined) { waits++; await gate.promise; }
    if (refuses) throw Object.assign(new Error("no space left on the drive"), { code: "ENOSPC" });
    return realFlush(path, kind);
  };
  return {
    hold: () => { gate = Promise.withResolvers(); waits = 0; },
    held: () => until(() => waits > 0),
    go: () => { const g = gate; gate = undefined; g?.resolve(); },
    refuse: (on = true) => { refuses = on; const g = gate; gate = undefined; g?.resolve(); },
  };
}
const ended = (p: Promise<unknown>): { is: string | undefined } => { const at: { is: string | undefined } = { is: undefined }; p.then(() => { at.is = "done"; }, (e: Error) => { at.is = e.message; }); return at; };

async function open(home = temp(), store = new MemorySecretStore()) {
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home, key, clock: new FakeClock(), self: { name: "Studio", os: "macos" } });
  const heard: string[] = [];
  registry.watch((c) => heard.push(c.type));
  /** The registry a start finds after the power went now. */
  const afterCut = async () => { const next = temp(); cpSync(home, next, { recursive: true }); return (await open(next, store)).registry; };
  return { home, store, key, registry, heard, afterCut };
}
async function peer(name = "Laptop") {
  const key = await DeviceKey.fromKey(generateEd25519());
  return { key, record: { id: key.id, name, kind: "desktop" as const, runsCore: true, computer: name, publicKey: key.publicKeyBase64 } };
}
const signed = (p: Awaited<ReturnType<typeof peer>>) => { const said = new TextEncoder().encode("hello"); return [said, p.key.sign(said)] as const; };

describe("a device removed", () => {
  test("it is out at once, before the drive has it; whoever asked, and the others, hear it only then; and it stays removed after a power cut", async () => {
    const d = await open(), p = await peer(), disk = drive();
    await d.registry.add(p.record, { via: "terminal" });
    d.heard.length = 0;
    disk.hold();
    const told: string[] = [];
    const asked = ended(revokeDevice({ registry: d.registry, store: d.store, group: { signRemoved: () => undefined, tellAll: () => void d.registry.kept().then(() => told.push("the others")) } } as never, p.record.id));
    // In the same step: gone from the list, its signature counts for nothing, its links are cut.
    expect([d.registry.list().length, await d.registry.verify(p.record.id, ...signed(p)), d.heard]).toEqual([1, false, ["revoked"]]);
    await disk.held();
    await aWhile();
    expect([asked.is, told]).toEqual([undefined, []]);
    disk.go();
    await until(() => asked.is !== undefined);
    expect([asked.is, told]).toEqual(["done", ["the others"]]);
    const next = await d.afterCut();
    expect([next.get(p.record.id)?.revokedAt !== undefined, next.list().length]).toEqual([true, 1]);
  });

  test("the drive refuses it: it stays out here, the person is told, and it is saved once the drive takes it", async () => {
    const d = await open(), p = await peer(), disk = drive();
    await d.registry.add(p.record, { via: "terminal" });
    const says: boolean[] = [], off = watchUnsaved((e) => { if (e.path.startsWith(d.home)) says.push(e.waits); });
    disk.refuse();
    await expect(d.registry.revoke(p.record.id)).rejects.toThrow(UNSAVED);
    expect([d.registry.list().length, await d.registry.verify(p.record.id, ...signed(p)), says]).toEqual([1, false, [true]]);
    disk.refuse(false);
    await d.registry.kept();
    expect(says).toEqual([true, false]);
    off();
    expect((await d.afterCut()).list().length).toBe(1);
  });
});

describe("a device paired", () => {
  test("nobody hears of it before the drive has it; then it is there after a power cut", async () => {
    const d = await open(), p = await peer(), disk = drive();
    disk.hold();
    const asked = ended(d.registry.add(p.record, { via: "terminal" }));
    await disk.held();
    await aWhile();
    // It is in no list either: a link of it that came up now would be one nobody else in the engine knows.
    expect([asked.is, d.heard, d.registry.get(p.record.id), d.registry.list().length]).toEqual([undefined, [], undefined, 1]);
    expect((await d.afterCut()).get(p.record.id)).toBeUndefined();
    disk.go();
    await until(() => asked.is !== undefined);
    expect([asked.is, d.heard]).toEqual(["done", ["added"]]);
    expect((await d.afterCut()).get(p.record.id)?.name).toBe("Laptop");
  });

  test("the drive refuses it: the person is told, it isn't paired, and no later change brings it", async () => {
    const d = await open(), p = await peer(), other = await peer("Server"), disk = drive();
    disk.refuse();
    await expect(d.registry.add(p.record, { via: "terminal" })).rejects.toThrow(UNSAVED);
    // (Nobody met it, so nobody hears that it went.)
    expect([d.registry.get(p.record.id), d.heard]).toEqual([undefined, []]);
    disk.refuse(false);
    await d.registry.add(other.record, { via: "terminal" });
    expect((await d.afterCut()).list().map((x) => x.name)).toEqual(["Studio", "Server"]);
  });

  test("removed while the drive still takes the pairing: it is out, and nobody hears that it came", async () => {
    const d = await open(), p = await peer(), disk = drive();
    disk.hold();
    const added = ended(d.registry.add(p.record, { via: "terminal" }));
    await disk.held();
    const removed = ended(d.registry.revoke(p.record.id));
    expect(d.registry.list().length).toBe(1);
    disk.go();
    await until(() => added.is !== undefined && removed.is !== undefined);
    expect([removed.is, d.heard]).toEqual(["done", ["revoked"]]);
    expect((await d.afterCut()).list().length).toBe(1);
  });
});

test("changes shortly after each other, the first still on its way to the drive: none is lost", async () => {
  const d = await open(), [p, q, r] = [await peer("One"), await peer("Two"), await peer("Three")], disk = drive();
  await d.registry.add(p.record, { via: "terminal" });
  await d.registry.add(q.record, { via: "terminal" });
  disk.hold();
  const first = d.registry.rename(p.record.id, "First");
  await disk.held();
  const all = [first, d.registry.revoke(q.record.id), d.registry.add(r.record, { via: "terminal" })];
  d.registry.setGroup({ id: "g1", joinedAt: 1, ownKey: "k", members: {} });
  await aWhile();
  disk.go();
  await Promise.all([...all, d.registry.kept()]);
  const next = await d.afterCut();
  expect([next.list().map((x) => x.name).sort(), next.get(q.record.id)?.revokedAt !== undefined, next.group()?.id]).toEqual([["First", "Studio", "Three"], true, "g1"]);
});

test("a file a plugin was given and is taken back: closed to it at once, told once the drive has it, gone after a power cut; one the drive refuses isn't given", async () => {
  const home = temp(), moss = join(home, ".moss"), disk = drive();
  mkdirSync(join(home, "Movies"), { recursive: true });
  mkdirSync(moss);
  const clip = join(home, "Movies", "clip.mp4"), T = (n: number) => `grant:00000000-0000-4000-8000-00000000000${n}`;
  writeFileSync(clip, "x");
  const start = (at = moss) => new PluginGrants({ mossHome: at, userHome: home, now: () => 1 });
  const grants = start(), call = (name: string, p: unknown) => pluginGrantMethods(grants)[name]!(p, { caller: { kind: "user" } } as never) as Promise<unknown>;
  const give = (n: number) => call("plugin.grant.add", { pluginId: "cutter", token: T(n), path: clip, kind: "file", access: "read" });
  const afterCut = () => { const next = temp(); cpSync(moss, next, { recursive: true }); return start(next).list("cutter").length; };
  await give(1);
  expect(afterCut()).toBe(1);
  disk.hold();
  const taken = ended(call("plugin.grant.remove", { pluginId: "cutter", token: T(1) }));
  await disk.held();
  await aWhile();
  expect([taken.is, grants.list("cutter"), grants.fencePaths("cutter")]).toEqual([undefined, [], { read: [], write: [] }]);
  disk.go();
  await until(() => taken.is !== undefined);
  expect([taken.is, afterCut()]).toEqual(["done", 0]);
  disk.refuse();
  await expect(give(2)).rejects.toThrow(UNSAVED);
  expect(grants.list("cutter")).toEqual([]);
  // One given to read, asked for to write too: refused by the drive, it is the one to read again.
  disk.refuse(false);
  await give(3);
  disk.refuse();
  await expect(call("plugin.grant.add", { pluginId: "cutter", token: T(3), path: clip, kind: "file", access: "write" })).rejects.toThrow(UNSAVED);
  expect([grants.list("cutter").map((g) => g.access), grants.fencePaths("cutter")]).toEqual([["read"], { read: [clip], write: [] }]);
});

test("the main environment chosen: told and followed once the drive has it; one the drive refuses leaves the choice as it was", async () => {
  const home = temp(), disk = drive(), devices = ["a", "b"].map((id) => ({ id, name: id, kind: "desktop", runsCore: true, publicKey: id, addedAt: 1, addedBy: "terminal" }));
  const start = (at = home) => new MainChoice({ home: at, self: "b", devices: () => devices as never });
  const choice = start(), heard: (string | null)[] = [];
  choice.acceptClaim("a", 5);
  await choice.kept();
  choice.watch((m) => heard.push(m));
  disk.hold();
  const asked = ended(choice.chooseSelf(10));
  await disk.held();
  await aWhile();
  // (Nothing here follows it either: the bots start for no choice that the others haven't been told of.)
  expect([asked.is, heard, choice.current()]).toEqual([undefined, [], "a"]);
  // Where the bots last ran is written meanwhile: the choice isn't lost by it.
  choice.noteRunner("a");
  disk.go();
  await until(() => asked.is !== undefined);
  await choice.kept();
  const next = temp();
  cpSync(home, next, { recursive: true });
  expect([asked.is, heard, start(next).current()]).toEqual(["done", ["b"], "b"]);
  choice.acceptClaim("a", 20);
  await choice.kept();
  // A later one of another's while the drive still takes this one's: that one stands.
  disk.hold();
  const passed = ended(choice.chooseSelf(22));
  await disk.held();
  expect([choice.acceptClaim("a", 21), choice.acceptClaim("a", 24)]).toEqual([false, true]);
  disk.go();
  await until(() => passed.is !== undefined);
  await choice.kept();
  expect([choice.current(), choice.record()!.at]).toEqual(["a", 24]);
  disk.refuse();
  await expect(choice.chooseSelf(30)).rejects.toThrow(UNSAVED);
  expect(choice.current()).toBe("a");
});

test("an app's answer key: taken once the drive has it; one the drive refuses isn't", async () => {
  const file = join(temp(), "devices", "program-keys.json"), disk = drive(), table = new ProgramKeyTable({ file });
  const key = generateEd25519(), publicKey = toBase64(key.publicKey), base = { device: "studio0000000001", program: "moss" as const, publicKey, held: "app-keychain" as const };
  const ask = () => table.register({ ...base, signature: toBase64(key.sign(new TextEncoder().encode(programAnswerKeyStatement(base)))) });
  disk.refuse();
  await expect(ask()).rejects.toThrow(UNSAVED);
  expect(table.keyOf(base.device, "moss")).toBeUndefined();
  disk.refuse(false);
  disk.hold();
  const asked = ended(ask());
  await disk.held();
  await aWhile();
  expect(asked.is).toBeUndefined();
  disk.go();
  await until(() => asked.is !== undefined);
  expect([asked.is, new ProgramKeyTable({ file }).keyOf(base.device, "moss")?.publicKey, basename(file)]).toEqual(["done", publicKey, "program-keys.json"]);
});
