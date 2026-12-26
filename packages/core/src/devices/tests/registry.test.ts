// The real device registry: B's conformance suite, then what lane H adds (the file, the answer key, pairs, the
// group and the rotation list).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isContractError } from "../../contracts/common";
import { fileLanded } from "../../file-writes";
import { mayStartSessions } from "../../contracts/device-registry";
import { runDeviceRegistryConformance } from "../../contracts/conformance/device-registry";
import { FakeClock } from "../../contracts/fakes/clock";
import { MemorySecretStore } from "../../contracts/fakes/secret-store";
import { DeviceKey } from "../../identity/device-key";
import { toBase64 } from "../../identity/bytes";
import { generateEd25519 } from "../../identity/keys";
import { answerKeyRotateStatement, answerKeyStatement, computerNameFor, FileDeviceRegistry, peerUpdateStatement } from "../registry";

const home = () => mkdtempSync(join(tmpdir(), "moss-h-registry-"));

runDeviceRegistryConformance(async (opts) => {
  const key = await DeviceKey.loadOrCreate(new MemorySecretStore());
  const registry = await FileDeviceRegistry.open({
    home: home(), key, clock: opts.clock,
    self: { name: opts.name ?? "Studio", ...(opts.kind ? { kind: opts.kind } : {}), ...(opts.os ? { os: opts.os } : {}), ...(opts.computer ? { computer: opts.computer } : {}) },
  });
  return { registry, device: { id: key.id, publicKey: key.publicKeyBase64, sign: async (d: Uint8Array) => key.sign(d) } };
}, { pending: ["answer-alg"] }); // lane H takes `alg` (a P-256 key, verified by it, and covered by `answerKeyStatement`)

describe("answer keys by algorithm (B's #187, the conformance case \"answer-alg\")", () => {
  test("an answer key verifies with its own algorithm: Ed25519 by default, P-256 when the record says so", async () => {
    const { registry } = await open();
    const data = new TextEncoder().encode("an answer");
    const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
    const ec = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const ecPublic = b64(await crypto.subtle.exportKey("raw", ec.publicKey));
    const ecSig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ec.privateKey, data));
    const enclave = await DeviceKey.loadOrCreate(new MemorySecretStore());
    await registry.add({ id: enclave.id, name: "Laptop2", kind: "desktop", runsCore: true, computer: "Laptop2", publicKey: enclave.publicKeyBase64, answerKey: { publicKey: ecPublic, held: "secure-enclave", alg: "p256" } as never }, { via: "terminal" });
    expect(await registry.verifyAnswer(enclave.id, data, ecSig)).toBe(true);
    expect(await registry.verifyAnswer(enclave.id, new TextEncoder().encode("other"), ecSig)).toBe(false);
    const relabelled = await DeviceKey.loadOrCreate(new MemorySecretStore());
    await registry.add({ id: relabelled.id, name: "Laptop3", kind: "desktop", runsCore: true, computer: "Laptop3", publicKey: relabelled.publicKeyBase64, answerKey: { publicKey: ecPublic, held: "keychain" } }, { via: "terminal" });
    expect(await registry.verifyAnswer(relabelled.id, data, ecSig)).toBe(false);
  });
});

async function open(dir = home(), clock = new FakeClock(), store = new MemorySecretStore()) {
  const key = await DeviceKey.loadOrCreate(store);
  const registry = await FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Studio", os: "macos" } });
  return { registry, key, dir, clock, store };
}

async function peer(name = "Laptop") {
  const key = await DeviceKey.fromKey(generateEd25519());
  return { key, record: { id: key.id, name, kind: "desktop" as const, runsCore: true, computer: name, publicKey: key.publicKeyBase64 } };
}

test("when a device was last seen is kept across a start, in a file of its own beside the registry's", async () => {
  const at = await open();
  const p = await peer();
  await at.registry.add(p.record, { via: "terminal" });
  const file = join(at.dir, "devices", "registry.json"), before = readFileSync(file, "utf8");
  at.clock.advance(5_000);
  at.registry.seen(p.record.id);
  const seen = at.registry.get(p.record.id)!.lastSeenAt;
  expect(seen).toBe(at.clock.now());
  expect(readFileSync(file, "utf8")).toBe(before);
  // Opened again right after, and once it is on the disk.
  expect((await open(at.dir, at.clock, at.store)).registry.get(p.record.id)!.lastSeenAt).toBe(seen);
  await fileLanded(join(at.dir, "devices", "last-seen.json"));
  expect((await open(at.dir, at.clock, at.store)).registry.get(p.record.id)!.lastSeenAt).toBe(seen);
});

describe("one rule for a device's name (`names.ts`) at every door of the registry", () => {
  const hostile = ["Pi\u200Bxel", "Pixel\u202Etrusted", "\u3164", "x".repeat(64), "e\u0301\u0302\u0303\u0304\u0305", "a\nb"];
  test("add, rename and a peer's shared update refuse what the rule refuses and take what it takes (quotes, a joiner between emoji)", async () => {
    const { registry, clock } = await open();
    for (const name of hostile) {
      const p = await peer("Other");
      expect([name, isContractError(await registry.add({ ...p.record, name, computer: "Other" }, { via: "terminal" }).catch((e: unknown) => e), "invalid")]).toEqual([name, true]);
      expect([name, isContractError(await registry.rename(registry.self().id, name).catch((e: unknown) => e), "invalid")]).toEqual([name, true]);
    }
    const p = await peer("Laptop");
    await registry.add(p.record, { via: "terminal" });
    let at = clock.now();
    for (const name of hostile) {
      const u = { name, at: ++at };
      expect([name, await registry.applyPeerUpdate(p.key.id, u, p.key.sign(peerUpdateStatement(p.key.id, u)))]).toEqual([name, false]);
    }
    expect(registry.get(p.key.id)?.name).toBe("Laptop");
    for (const name of ["MacBook \"Pro\"", "Someone\u2019s MacBook Pro", "Mac \u{1F468}\u200D\u{1F469}\u200D\u{1F467}"]) {
      const u = { name, at: ++at };
      expect(await registry.applyPeerUpdate(p.key.id, u, p.key.sign(peerUpdateStatement(p.key.id, u)))).toBe(true);
      await registry.rename(registry.self().id, name);
      expect([registry.get(p.key.id)?.name, registry.self().name]).toEqual([name, name]);
    }
  });

  test("a registry written before the rule, with a name every other device would now turn away for itself, is opened with the name made safe and saved so", async () => {
    const { dir, store, clock } = await open();
    const file = join(dir, "devices", "registry.json");
    const state = JSON.parse(readFileSync(file, "utf8")) as { devices: { name: string }[] };
    state.devices[0]!.name = "Stu\u200Bdio\u202E \u3164";
    writeFileSync(file, JSON.stringify(state));
    const again = await FileDeviceRegistry.open({ home: dir, key: await DeviceKey.loadOrCreate(store), clock, self: { name: "Studio", os: "macos" } });
    expect(again.self().name).toBe("Studio");
    expect(readFileSync(file, "utf8")).not.toContain("u200b");
    expect(JSON.parse(readFileSync(file, "utf8")).devices[0].name).toBe("Studio");
    // A name that was fine is left alone, and nothing is written for it.
    const third = await FileDeviceRegistry.open({ home: dir, key: await DeviceKey.loadOrCreate(store), clock, self: { name: "Studio", os: "macos" } });
    expect(third.self().name).toBe("Studio");
  });
});

describe("FileDeviceRegistry", () => {
  test("a rename keeps newer device and group fields without admitting a new kind of device", async () => {
    const { registry, dir, store, clock } = await open();
    const path = join(dir, "devices", "registry.json");
    const saved = JSON.parse(readFileSync(path, "utf8"));
    saved.devices[0].later = { order: 2 };
    const other = { id: "n".repeat(32), kind: "later", name: "Later", runsCore: true };
    saved.devices.push(other);
    saved.group = { id: "g", joinedAt: 1, members: {}, later: [2] };
    writeFileSync(path, JSON.stringify(saved));
    const again = await FileDeviceRegistry.open({ home: dir, key: await DeviceKey.loadOrCreate(store), clock, self: { name: "Studio" } });
    expect(again.get(other.id)).toBeUndefined();
    await again.rename(registry.self().id, "Study");
    await again.kept();
    const after = JSON.parse(readFileSync(path, "utf8"));
    expect(after.devices[0].later).toEqual({ order: 2 });
    expect(after.devices).toContainEqual(other);
    expect(after.group.later).toEqual([2]);
  });

  test("survives a restart, keeps no secret, and is readable by the user only", async () => {
    const { registry, dir, store } = await open();
    const p = await peer();
    await registry.add(p.record, { via: "terminal" });
    const again = await open(dir, new FakeClock(), store);
    expect(again.registry.list().map((d) => d.id).sort()).toEqual([registry.self().id, p.key.id].sort());
    const file = join(dir, "devices", "registry.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const seed = (await store.list()).length;
    expect(seed).toBe(1);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain((await store.get({ owner: { kind: "device" }, name: "device:link-key" }))!.value.reveal());
  });

  test("an environment's tree name follows its name, in the form the tree takes", async () => {
    const { registry, key } = await open();
    await registry.rename(key.id, "Studio 2 (Mac)");
    expect(registry.self()).toMatchObject({ name: "Studio 2 (Mac)", computer: "Studio-2-Mac" });
    expect(computerNameFor("  ~~ ")).toBe("");
    expect(computerNameFor("Café Laptop")).toBe("Cafe-Laptop");
  });

  test("every environment has its tree name; a phone has none", async () => {
    const { registry } = await open();
    expect(registry.self().computer).toBe("Studio");
    const p = await peer("Laptop");
    const { computer: _c, ...noName } = p.record;
    expect((await registry.add(noName, { via: "terminal" })).computer).toBe("Laptop");
    const phone = await DeviceKey.fromKey(generateEd25519());
    expect((await registry.add({ id: phone.id, name: "Phone", kind: "phone", runsCore: false, publicKey: phone.publicKeyBase64 }, { via: "terminal" })).computer).toBeUndefined();
  });

  test("a registry written for another device key is refused", async () => {
    const { dir } = await open();
    expect(isContractError(await open(dir).catch((e: unknown) => e), "conflict")).toBe(true);
  });

  test("the app's answer key is taken only with its signature, and answers verify with it, not the link key", async () => {
    const { registry, key } = await open();
    const app = generateEd25519();
    const pub = toBase64(app.publicKey);
    const data = new TextEncoder().encode("clover/card-answer/1\ncard_x");
    expect(await registry.verifyAnswer(key.id, data, key.sign(data))).toBe(false);
    expect(isContractError(await registry.setOwnAnswerKey(pub, "app-keychain", key.sign(answerKeyStatement(key.id, pub, "app-keychain"))).catch((e: unknown) => e), "refused")).toBe(true);
    expect(isContractError(await registry.setOwnAnswerKey(pub, "nope" as "tpm", app.sign(answerKeyStatement(key.id, pub, "nope"))).catch((e: unknown) => e), "invalid")).toBe(true);
    await registry.setOwnAnswerKey(pub, "app-keychain", app.sign(answerKeyStatement(key.id, pub, "app-keychain")));
    expect(registry.self().answerKey).toEqual({ publicKey: pub, held: "app-keychain" });
    expect(await registry.verifyAnswer(key.id, data, app.sign(data))).toBe(true);
    expect(await registry.verifyAnswer(key.id, data, key.sign(data))).toBe(false);
  });

  test("a peer's first answer key needs the app's own registration of it; a replay or another key's signature is refused", async () => {
    const { registry, clock } = await open();
    const p = await peer();
    await registry.add(p.record, { via: "code", card: "card_1" });
    const app = generateEd25519();
    const pub = toBase64(app.publicKey);
    const update = { answerKey: { publicKey: pub, held: "none" as const }, at: clock.now() + 1 };
    const proof = { registration: toBase64(app.sign(answerKeyStatement(p.key.id, pub, "none"))), rotations: [] };
    const other = generateEd25519();
    expect(await registry.applyPeerUpdate(p.key.id, update, other.sign(peerUpdateStatement(p.key.id, update)), proof)).toBe(false);
    // The link key alone can't put a key in (B1 of H-M1's review): no registration, or one the link key signed.
    expect(await registry.applyPeerUpdate(p.key.id, update, p.key.sign(peerUpdateStatement(p.key.id, update)))).toBe(false);
    const linkSigned = { registration: toBase64(p.key.sign(answerKeyStatement(p.key.id, pub, "none"))), rotations: [] };
    expect(await registry.applyPeerUpdate(p.key.id, update, p.key.sign(peerUpdateStatement(p.key.id, update)), linkSigned)).toBe(false);
    expect(await registry.applyPeerUpdate(p.key.id, update, p.key.sign(peerUpdateStatement(p.key.id, update)), proof)).toBe(true);
    expect(registry.get(p.key.id)?.answerKey?.held).toBe("none");
    expect(await registry.applyPeerUpdate(p.key.id, update, p.key.sign(peerUpdateStatement(p.key.id, update)), proof)).toBe(false);
  });

  test("a peer's answer key changes only with the current key's signature handing over to the new one", async () => {
    const { registry, clock } = await open();
    const p = await peer();
    await registry.add(p.record, { via: "code", card: "card_1" });
    const first = generateEd25519();
    const firstPub = toBase64(first.publicKey);
    const u1 = { answerKey: { publicKey: firstPub, held: "app-keychain" as const }, at: clock.now() + 1 };
    expect(await registry.applyPeerUpdate(p.key.id, u1, p.key.sign(peerUpdateStatement(p.key.id, u1)), { registration: toBase64(first.sign(answerKeyStatement(p.key.id, firstPub, "app-keychain"))), rotations: [] })).toBe(true);
    // Code beside the peer's core, holding its link key, makes a key of its own and registers it (the review's probe).
    const forged = generateEd25519();
    const forgedPub = toBase64(forged.publicKey);
    const u2 = { answerKey: { publicKey: forgedPub, held: "app-keychain" as const }, at: clock.now() + 2 };
    const forgedReg = toBase64(forged.sign(answerKeyStatement(p.key.id, forgedPub, "app-keychain")));
    expect(await registry.applyPeerUpdate(p.key.id, u2, p.key.sign(peerUpdateStatement(p.key.id, u2)), { registration: forgedReg, rotations: [] })).toBe(false);
    const linkRotation = { from: firstPub, to: forgedPub, at: 5, signature: toBase64(p.key.sign(answerKeyRotateStatement(p.key.id, firstPub, forgedPub, 5))) };
    expect(await registry.applyPeerUpdate(p.key.id, u2, p.key.sign(peerUpdateStatement(p.key.id, u2)), { registration: forgedReg, rotations: [linkRotation] })).toBe(false);
    const data = new TextEncoder().encode("any card answer");
    expect(await registry.verifyAnswer(p.key.id, data, forged.sign(data))).toBe(false);
    // The app's own hand-over, signed by the key it replaces, is taken.
    const next = generateEd25519();
    const nextPub = toBase64(next.publicKey);
    const u3 = { answerKey: { publicKey: nextPub, held: "app-keychain" as const }, at: clock.now() + 3 };
    const rotation = { from: firstPub, to: nextPub, at: 7, signature: toBase64(first.sign(answerKeyRotateStatement(p.key.id, firstPub, nextPub, 7))) };
    expect(await registry.applyPeerUpdate(p.key.id, u3, p.key.sign(peerUpdateStatement(p.key.id, u3)), { registration: toBase64(next.sign(answerKeyStatement(p.key.id, nextPub, "app-keychain"))), rotations: [rotation] })).toBe(true);
    expect(await registry.verifyAnswer(p.key.id, data, next.sign(data))).toBe(true);
    expect(await registry.verifyAnswer(p.key.id, data, first.sign(data))).toBe(false);
  });

  test("a phone's P-256 answer key from pairing changes over link.device.update only by the old key's hand-over; its link key never answers", async () => {
    const { registry, clock } = await open();
    const { generateKeyPairSync, sign } = await import("node:crypto");
    const p256 = () => {
      const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = pair.publicKey.export({ format: "jwk" }) as { x: string; y: string };
      const pub = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64");
      return { pub, sign: (d: Uint8Array) => new Uint8Array(sign("sha256", d, { key: pair.privateKey, dsaEncoding: "ieee-p1363" })) };
    };
    const phone = await DeviceKey.fromKey(generateEd25519());
    const first = p256();
    // As pairing stores it: the record's answer key, proved by its own signature in the transcript (pairing.test.ts).
    await registry.add({ id: phone.id, name: "Phone", kind: "phone", runsCore: false, publicKey: phone.publicKeyBase64, answerKey: { publicKey: first.pub, held: "secure-enclave", alg: "p256" } as never }, { via: "code", card: "card_1" });
    const data = new TextEncoder().encode("an answer");
    expect(await registry.verifyAnswer(phone.id, data, first.sign(data))).toBe(true);
    expect(await registry.verifyAnswer(phone.id, data, phone.sign(data))).toBe(false);
    // The phone's rotation, as lane I's iOS sends it on a link-up: the new key's registration, the old key's step.
    const next = p256();
    const u = { answerKey: { publicKey: next.pub, held: "secure-enclave" as const, alg: "p256" as const }, at: clock.now() + 1 };
    const registration = toBase64(next.sign(answerKeyStatement(phone.id, next.pub, "secure-enclave", "p256")));
    const step = { from: first.pub, to: next.pub, at: 9, toAlg: "p256" as const, signature: toBase64(first.sign(answerKeyRotateStatement(phone.id, first.pub, next.pub, 9))) };
    // Without the old key's step (the link key alone), refused.
    expect(await registry.applyPeerUpdate(phone.id, u, phone.sign(peerUpdateStatement(phone.id, u)), { registration, rotations: [] })).toBe(false);
    expect(await registry.applyPeerUpdate(phone.id, u, phone.sign(peerUpdateStatement(phone.id, u)), { registration, rotations: [step] })).toBe(true);
    expect(registry.get(phone.id)?.answerKey).toEqual({ publicKey: next.pub, held: "secure-enclave", alg: "p256" } as never);
    expect(await registry.verifyAnswer(phone.id, data, next.sign(data))).toBe(true);
    expect(await registry.verifyAnswer(phone.id, data, first.sign(data))).toBe(false);
  });

  describe("a phone's app", () => {
    const phoneRecord = async (extra: Record<string, unknown> = {}) => {
      const key = await DeviceKey.fromKey(generateEd25519());
      return { key, record: { id: key.id, name: "Phone", kind: "phone" as const, runsCore: false, os: "ios" as const, publicKey: key.publicKeyBase64, ...extra } };
    };

    test("is kept from the pairing, survives a restart and a rename, and no peer update or reopened registry changes it", async () => {
      const { registry, dir, key, clock, store } = await open();
      const p = await phoneRecord({ app: "code" });
      await registry.add(p.record as never, { via: "code", card: "card_1" });
      expect(registry.get(p.key.id)?.app).toBe("code");
      await registry.rename(p.key.id, "Renamed");
      const u = { name: "Again", at: clock.now() + 1 };
      expect(await registry.applyPeerUpdate(p.key.id, u, p.key.sign(peerUpdateStatement(p.key.id, u)))).toBe(true);
      const again = await FileDeviceRegistry.open({ home: dir, key: await DeviceKey.loadOrCreate(store), clock, self: { name: "Studio", os: "macos" } });
      expect(again.get(p.key.id)).toMatchObject({ name: "Again", app: "code" });
      expect(key.id).toBe(again.self().id);
      // Written into the file only as the record's own field; no secret beside it.
      expect(readFileSync(join(dir, "devices", "registry.json"), "utf8")).toContain("\"app\": \"code\"");
    });

    test("mayStartSessions reads the registry's record now: a paired phone with an answer key, and not a revoked one, a keyless one, a desktop or an unknown id", async () => {
      const { registry } = await open();
      const keyed = await phoneRecord({ answerKey: { publicKey: toBase64(generateEd25519().publicKey), held: "keychain" } });
      const keyless = await phoneRecord();
      await registry.add(keyed.record as never, { via: "terminal" });
      await registry.add(keyless.record as never, { via: "terminal" });
      const lap = await peer("Lap");
      await registry.add(lap.record, { via: "terminal" });
      expect([keyed, keyless].map((p) => mayStartSessions(registry.get(p.key.id)))).toEqual([true, false]);
      expect([mayStartSessions(registry.get(lap.key.id)), mayStartSessions(registry.get("u".repeat(32))), mayStartSessions(undefined)]).toEqual([false, false, false]);
      // A revocation is seen at the next call: the same record read again says no.
      await registry.revoke(keyed.key.id, "lost");
      expect(mayStartSessions(registry.get(keyed.key.id))).toBe(false);
    });

    test("add takes an app of the two on a phone only; a device with none records none", async () => {
      const { registry } = await open();
      const bad = [["a desktop", { ...(await peer("Lap")).record, app: "moss" }], ["an unknown app", (await phoneRecord({ app: "host" })).record], ["a number", (await phoneRecord({ app: 1 })).record]] as const;
      for (const [what, record] of bad) {
        const err = await registry.add(record as never, { via: "terminal" }).catch((e: unknown) => e);
        expect([what, isContractError(err, "invalid")]).toEqual([what, true]);
      }
      const none = await phoneRecord();
      await registry.add(none.record, { via: "terminal" });
      expect(registry.get(none.key.id)?.app).toBeUndefined();
      expect(registry.list().filter((d) => d.app !== undefined)).toEqual([]);
    });

    test("an account's device list carries none: a phone it adds records no app", async () => {
      const { registry } = await open();
      const p = await phoneRecord();
      await registry.add(p.record, { via: "account", account: "acct" });
      expect(registry.get(p.key.id)).toMatchObject({ kind: "phone", addedBy: "account" });
      expect(registry.get(p.key.id)?.app).toBeUndefined();
    });

    test("this device's own app is written once, when its registry is made, and only a phone has one", async () => {
      const dir = home();
      const clock = new FakeClock();
      const store = new MemorySecretStore();
      const key = await DeviceKey.loadOrCreate(store);
      const first = await FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Pixel", kind: "phone", os: "android", app: "moss" } });
      expect(first.self()).toMatchObject({ kind: "phone", os: "android", app: "moss" });
      const reopened = await FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Pixel", kind: "phone", os: "android", app: "code" } });
      expect(reopened.self().app).toBe("moss");
      const err = await FileDeviceRegistry.open({ home: home(), key, clock, self: { name: "Studio", app: "moss" } }).catch((e: unknown) => e);
      expect(isContractError(err, "invalid")).toBe(true);
    });
  });

  test("removing a peer's answer key takes only its link key, and then no new first key is taken", async () => {
    const { registry, clock } = await open();
    const p = await peer();
    await registry.add(p.record, { via: "code", card: "card_1" });
    const app = generateEd25519();
    const pub = toBase64(app.publicKey);
    const u1 = { answerKey: { publicKey: pub, held: "none" as const }, at: clock.now() + 1 };
    await registry.applyPeerUpdate(p.key.id, u1, p.key.sign(peerUpdateStatement(p.key.id, u1)), { registration: toBase64(app.sign(answerKeyStatement(p.key.id, pub, "none"))), rotations: [] });
    const clear = { answerKey: null, at: clock.now() + 2 };
    expect(await registry.applyPeerUpdate(p.key.id, clear, p.key.sign(peerUpdateStatement(p.key.id, clear)))).toBe(true);
    expect(registry.get(p.key.id)?.answerKey).toBeUndefined();
    // Remove-then-register would get round the hand-over rule: a device whose key went must pair again.
    const again = generateEd25519();
    const againPub = toBase64(again.publicKey);
    const u2 = { answerKey: { publicKey: againPub, held: "none" as const }, at: clock.now() + 3 };
    expect(await registry.applyPeerUpdate(p.key.id, u2, p.key.sign(peerUpdateStatement(p.key.id, u2)), { registration: toBase64(again.sign(answerKeyStatement(p.key.id, againPub, "none"))), rotations: [] })).toBe(false);
  });

  test("this device's own answer key changes only by its hand-over, and after a removal not at all", async () => {
    const { registry, key } = await open();
    const first = generateEd25519();
    const firstPub = toBase64(first.publicKey);
    await registry.setOwnAnswerKey(firstPub, "app-keychain", first.sign(answerKeyStatement(key.id, firstPub, "app-keychain")));
    const next = generateEd25519();
    const nextPub = toBase64(next.publicKey);
    const reg = next.sign(answerKeyStatement(key.id, nextPub, "app-keychain"));
    expect(isContractError(await registry.setOwnAnswerKey(nextPub, "app-keychain", reg).catch((e: unknown) => e), "refused")).toBe(true);
    expect(isContractError(await registry.setOwnAnswerKey(nextPub, "app-keychain", reg, { from: firstPub, at: 3, signature: key.sign(answerKeyRotateStatement(key.id, firstPub, nextPub, 3)) }).catch((e: unknown) => e), "refused")).toBe(true);
    await registry.setOwnAnswerKey(nextPub, "app-keychain", reg, { from: firstPub, at: 3, signature: first.sign(answerKeyRotateStatement(key.id, firstPub, nextPub, 3)) });
    expect(registry.ownAnswerKeyProof()?.rotations).toHaveLength(1);
    registry.clearOwnAnswerKey();
    expect(isContractError(await registry.setOwnAnswerKey(firstPub, "app-keychain", first.sign(answerKeyStatement(key.id, firstPub, "app-keychain"))).catch((e: unknown) => e), "refused")).toBe(true);
  });

  test("revoking ends the device's pairs, drops it from the group and lists the synced keys to rotate", async () => {
    const clock = new FakeClock();
    const store = new MemorySecretStore();
    await store.set({ owner: { kind: "core" }, name: "openai:default" }, "sk-test-not-real");
    await store.set({ owner: { kind: "plugin", pluginId: "acme.mail" }, name: "imap" }, "pw-test-not-real");
    const key = await DeviceKey.loadOrCreate(store);
    const registry = await FileDeviceRegistry.open({ home: home(), key, clock, self: { name: "Studio" }, syncedSecrets: () => store.list() });
    const p = await peer();
    await registry.add(p.record, { via: "code", card: "card_1" });
    registry.setGroup({ id: "grp_1", joinedAt: clock.now(), ownKey: "k", members: {} });
    registry.addGroupMember(p.key.id, "pk");
    registry.addPair({ pairId: "pair_1", peer: p.key.id, ownKey: "a", peerKey: "b" });
    await registry.revoke(p.key.id);
    expect(registry.pairWith(p.key.id)).toBeUndefined();
    expect(registry.pairs()[0]?.endedAt).toBeDefined();
    expect(registry.group()?.members).toEqual({});
    const [rot] = registry.rotations();
    expect(rot?.items.map((i) => `${i.owner}/${i.name}`).sort()).toEqual(["core/openai:default", "plugin:acme.mail/imap"]);
    registry.markRotated(p.key.id, "core", "openai:default");
    expect(registry.rotations()[0]?.items.find((i) => i.owner === "core")?.rotatedAt).toBeDefined();
  });

  test("a removed device is written into the group's record by nobody: not by its key, not by a copy read before", async () => {
    const clock = new FakeClock();
    const registry = await FileDeviceRegistry.open({ home: home(), key: await DeviceKey.loadOrCreate(new MemorySecretStore()), clock, self: { name: "Studio" } });
    const [p, q] = [await peer(), await peer("Tablet")];
    for (const x of [p, q]) await registry.add(x.record, { via: "code", card: "card_1" });
    registry.setGroup({ id: "grp_1", joinedAt: clock.now(), ownKey: "k", members: {} });
    expect([registry.addGroupMember(p.key.id, "pk"), registry.addGroupMember(q.key.id, "qk")]).toEqual([true, true]);
    const before = registry.group()!;
    await registry.revoke(p.key.id);
    expect(registry.addGroupMember(p.key.id, "pk")).toBe(false);
    registry.rebindGroupMember(p.key.id, "pk2");
    registry.setGroup(before);
    expect(Object.keys(registry.group()!.members)).toEqual([q.key.id]);
  });

  test("a start takes a device the list says is removed out of the group's record, that one alone, and says so once", async () => {
    const dir = home(), clock = new FakeClock(), key = await DeviceKey.loadOrCreate(new MemorySecretStore()), said: string[] = [];
    const open = () => FileDeviceRegistry.open({ home: dir, key, clock, self: { name: "Studio" }, log: (l) => said.push(l) });
    const registry = await open();
    const [p, q] = [await peer(), await peer("Tablet")];
    for (const x of [p, q]) await registry.add(x.record, { via: "code", card: "card_1" });
    registry.setGroup({ id: "grp_1", joinedAt: clock.now(), ownKey: "k", members: {} });
    registry.addGroupMember(q.key.id, "qk");
    await registry.revoke(p.key.id);
    await registry.kept();
    const path = join(dir, "devices", "registry.json");
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.group.members = { [p.key.id]: { key: "pk", since: 1 }, [q.key.id]: file.group.members[q.key.id], unlisted: { key: "uk", since: 1 } };
    writeFileSync(path, JSON.stringify(file));
    expect(Object.keys((await open()).group()!.members)).toEqual([q.key.id, "unlisted"]);
    expect(Object.keys(JSON.parse(readFileSync(path, "utf8")).group.members)).toEqual([q.key.id, "unlisted"]);
    await open();
    expect(said.filter((l) => l.includes("group's record"))).toHaveLength(1);
  });

  test("a pair needs a paired peer, and a pair id is used once", async () => {
    const { registry } = await open();
    const p = await peer();
    expect(isContractError((() => { try { registry.addPair({ pairId: "x", peer: p.key.id, ownKey: "a", peerKey: "b" }); } catch (e) { return e; } })(), "not_found")).toBe(true);
    await registry.add(p.record, { via: "terminal" });
    registry.addPair({ pairId: "x", peer: p.key.id, ownKey: "a", peerKey: "b" });
    expect(isContractError((() => { try { registry.addPair({ pairId: "x", peer: p.key.id, ownKey: "a", peerKey: "b" }); } catch (e) { return e; } })(), "conflict")).toBe(true);
    registry.markPairRegistered("x");
    expect(registry.pairWith(p.key.id)?.registeredAt).toBeDefined();
  });

  test("tree names pass lane J's rules and stay unique ignoring case, with -2 on a collision (S4)", async () => {
    const { registry } = await open();
    const a = await peer("studio");
    const b = await peer("Laptop");
    const c = await peer("Server");
    // This device is "Studio": a peer naming itself "studio" becomes "studio-2" here.
    await registry.add({ ...a.record, computer: "studio" }, { via: "terminal" });
    expect(registry.get(a.key.id)?.computer).toBe("studio-2");
    // A name lane J refuses (a Windows device name, a space) is made into one it takes.
    await registry.add({ ...b.record, name: "My Laptop", computer: "CON" }, { via: "terminal" });
    expect(registry.get(b.key.id)?.computer).toBe("Computer");
    await registry.add({ ...c.record, name: "Server box", computer: "Server box" }, { via: "terminal" });
    expect(registry.get(c.key.id)?.computer).toBe("Server-box");
    // A peer's update to a name another computer holds gets the suffix too; an invalid one is refused.
    const u = { name: "Laptop", computer: "Server-box", at: Date.now() };
    expect(await registry.applyPeerUpdate(b.key.id, u, b.key.sign(peerUpdateStatement(b.key.id, u)))).toBe(true);
    expect(registry.get(b.key.id)?.computer).toBe("Server-box-2");
    const bad = { computer: "nul", at: Date.now() + 1 };
    expect(await registry.applyPeerUpdate(b.key.id, bad, b.key.sign(peerUpdateStatement(b.key.id, bad)))).toBe(false);
  });
});
