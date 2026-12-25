// The one reading of who belongs (devices/belong.ts): a device paired with one member belongs for all of them, one nobody
// confirmed doesn't, and one that was removed or left is out, with everything it signed from then on, whatever order the
// statements come in.
import { describe, expect, test } from "bun:test";
import type { DeviceKey } from "../../identity/device-key";
import { makeDeviceKey } from "../../links/testing";
import { type BelongRecord, type GroupSet, mergeSets, type OutStatement, outsOf, readGroup, replacesPhoneBytes, samePhoneBytes, signIn, signOut, signSame, statementId, tidy } from "../belong";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const rec = (k: DeviceKey, name: string, kind: "desktop" | "phone" = "desktop"): BelongRecord => ({ id: k.id, name, kind, runsCore: kind !== "phone", publicKey: k.publicKeyBase64 });
const empty = (): GroupSet => ({ ins: [], outs: [] });
const members = (set: GroupSet, self: DeviceKey): string[] => [...readGroup(set, self.id).members.values()].map((d) => d.name).sort();
/** Two computers confirmed a pairing: each signs for the other. */
function paired(a: DeviceKey, an: string, b: DeviceKey, bn: string): GroupSet {
  return { ins: [signIn(a, 0, rec(b, bn), 0), signIn(b, 0, rec(a, an), 0)], outs: [] };
}
const all = (...sets: GroupSet[]): GroupSet => {
  const out = empty();
  for (const s of sets) mergeSets(out, s);
  return out;
};
/** `who` removed on `a` (or leaving, when the two are one): what `a` reads in `set` is what its out says it knows and keeps. */
function removal(a: DeviceKey, who: DeviceKey, set: GroupSet): OutStatement {
  const r = readGroup(set, a.id);
  const signed = [...set.ins, ...set.outs, ...(set.same ?? [])].filter((s) => s.key === who.publicKeyBase64).map(statementId);
  return signOut(a, 0, who.id, r.stays.get(who.id) ?? 0, [...r.members.keys()], signed.filter((id) => r.counts.has(id)));
}
const also = (set: GroupSet, ...outs: OutStatement[]): GroupSet => ({ ...set, outs: [...set.outs, ...outs] });
/** Every order the outs can come in reads alike. */
function reads(set: GroupSet, self: DeviceKey): string[] {
  const one = members(set, self);
  expect(members({ ins: [...set.ins].reverse(), outs: [...set.outs].reverse() }, self)).toEqual(one);
  return one;
}

describe("who belongs", () => {
  test("a device paired with one member belongs for all of them, and two groups that pair are one", async () => {
    const [a, b, c, d, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(c, "C", d, "D"), { ins: [signIn(d, 0, rec(p, "Phone", "phone"), 0)], outs: [] });
    expect(reads(set, a)).toEqual(["B"]);
    mergeSets(set, paired(b, "B", c, "C"));
    expect(reads(set, a)).toEqual(["B", "C", "D", "Phone"]);
    expect(reads(set, d)).toEqual(["A", "B", "C", "Phone"]);
  });

  test("a device nobody confirmed is not in, and a statement that isn't signed as it says is not taken", async () => {
    const [a, b, x, y] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(x, "X", y, "Y"), { ins: [signIn(x, 0, rec(a, "A"), 0)], outs: [] });
    expect(reads(set, a)).toEqual(["B"]);
    const good = signIn(b, 0, rec(x, "X"), 0);
    const other = empty();
    expect(mergeSets(other, { ins: [{ ...good, key: a.publicKeyBase64 }, { ...good, gen: 1 }, { ...good, device: rec(y, "Y") }], outs: [] })).toBe(false);
    expect(mergeSets(other, { ins: [good], outs: [] })).toBe(true);
  });

  test("a phone lets nobody in", async () => {
    const [a, p, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all({ ins: [signIn(a, 0, rec(p, "Phone", "phone"), 0), signIn(p, 0, rec(x, "X"), 0)], outs: [] });
    expect(reads(set, a)).toEqual(["Phone"]);
  });
});

describe("who is out", () => {
  test("a removed device is out for all; the ones it rightly brought in stay, by the word of the one that removed it", async () => {
    const [a, b, c, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    // B is the one everyone paired with; it let the phone in.
    const set = all(paired(a, "A", b, "B"), paired(b, "B", c, "C"), { ins: [signIn(b, 0, rec(p, "Phone", "phone"), 0)], outs: [] });
    set.outs.push(removal(a, b, set));
    expect(reads(set, a)).toEqual(["C", "Phone"]);
    expect(reads(set, c)).toEqual(["A", "Phone"]);
    expect(readGroup(set, b.id).selfOut).toBe(true);
  });

  test("a device a removed one brings in after its removal is not in, also where the removal is heard late", async () => {
    const [a, b, c, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"));
    const out = removal(a, b, set);
    // C hasn't heard: B brings X in there.
    mergeSets(set, paired(b, "B", x, "X"));
    expect(reads(set, c)).toEqual(["A", "B", "X"]);
    set.outs.push(out);
    expect(reads(set, c)).toEqual(["A"]);
    expect(reads(set, a)).toEqual(["C"]);
  });

  test("a removal a removed device signs after its own removal counts for nothing; one it signed before, which the others had heard, stays", async () => {
    const [a, b, c, d] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"), paired(b, "B", d, "D"));
    const before = removal(b, d, set);
    const after = removal(b, c, also(set, before));
    set.outs.push(before, removal(a, b, also(set, before)), after);
    expect(reads(set, a)).toEqual(["C"]);
    expect(reads(set, c)).toEqual(["A"]);
  });

  test("two devices that removed each other are both out, and the rest stay", async () => {
    const [a, b, c, d] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"), paired(c, "C", d, "D"));
    set.outs.push(removal(a, b, set), removal(b, a, set), removal(b, d, set));
    expect(reads(set, c)).toEqual(["D"]);
    expect(reads(set, d)).toEqual(["C"]);
  });

  test("a device that leaves is out by its own word, and what it brought in stays", async () => {
    const [a, b, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(b, 0, rec(p, "Phone", "phone"), 0)], outs: [] });
    set.outs.push(removal(b, b, set));
    expect(reads(set, a)).toEqual(["Phone"]);
  });

  test("a removed device is back only by a new pairing: the same statement again, or another member's old one, changes nothing", async () => {
    const [a, b, c, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"));
    set.outs.push(removal(a, b, set));
    // C was paired with B too, and was off when B was removed.
    mergeSets(set, paired(c, "C", b, "B"));
    expect(reads(set, a)).toEqual(["C"]);
    set.ins.push(signIn(c, 0, rec(b, "B"), 7, 0, outsOf(set, b.id)));
    expect(reads(set, a)).toEqual(["B", "C"]);
    // What it signed in the stay that ended is still nothing.
    set.ins.push(signIn(b, 0, rec(x, "X"), 0));
    expect(reads(set, a)).toEqual(["B", "C"]);
    set.ins.push(signIn(b, 7, rec(x, "X"), 0));
    expect(reads(set, a)).toEqual(["B", "C", "X"]);
  });

  test("a removed environment is out, whatever number it was told with; a removal that hadn't heard of the new pairing ends that too", async () => {
    const [a, b, c] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", c, "C"), { ins: [signIn(a, 0, rec(b, "B"), 2_000_000_000)], outs: [] });
    expect(reads(set, c)).toEqual(["A", "B"]);
    const unheard = signOut(c, 0, b.id, 0, [a.id], []);
    expect(reads(also(set, unheard), a)).toEqual(["C"]);
    expect(reads(also(set, unheard), c)).toEqual(["A"]);
    const again = also(set, unheard);
    again.ins.push(signIn(a, 0, rec(b, "B"), 5, 0, outsOf(again, b.id)));
    expect(reads(again, c)).toEqual(["A", "B"]);
  });

  test("a stranger's word makes nobody a computer, and changes nothing else", async () => {
    const [a, b, p, x, y] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(b, 0, rec(p, "Phone", "phone"), 0), signIn(p, 0, rec(y, "Y"), 0)], outs: [] });
    const was = readGroup(set, a.id);
    mergeSets(set, { ins: [signIn(x, 0, rec(p, "Phone"), 0), signIn(x, 0, rec(b, "B"), 9)], outs: [signOut(x, 0, b.id, 0, [], [])], same: [signSame(x, 0, [{ device: p.id, gen: 0 }, { device: y.id, gen: 0 }])] });
    expect(reads(set, a)).toEqual(["B", "Phone"]);
    const now = readGroup(set, a.id);
    expect([now.stays, now.gone, now.phones, now.counts]).toEqual([was.stays, was.gone, was.phones, was.counts]);
    // And it stays nowhere.
    expect(tidy(set, a.id)).toBe(true);
    expect([...set.ins, ...set.outs, ...(set.same ?? [])].some((s) => s.key === x.publicKeyBase64 || s.key === p.publicKeyBase64)).toBe(false);
    expect(reads(set, a)).toEqual(["B", "Phone"]);
  });

  test("a removal is heard in a full set, and what the removed one signed makes room", async () => {
    const [a, b, c, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(c, "C", b, "B"));
    const out = removal(a, c, set);
    for (let n = 1; n <= 1024; n++) set.outs.push(signOut(c, 0, x.id, n, [], []));
    tidy(set, b.id);
    expect(set.outs).toHaveLength(1024);
    set.outs.push(out);
    tidy(set, b.id);
    expect(set.outs).toHaveLength(1024);
    expect(set.outs.some((o) => o.sig === out.sig)).toBe(true);
    expect(members(set, b)).toEqual(["A"]);
  });

  test("a phone's new name is the latest one a member gave it", async () => {
    const [a, b, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(a, 0, rec(p, "Phone", "phone"), 0), signIn(b, 0, rec(p, "Pocket", "phone"), 0, 1)], outs: [] });
    expect(reads(set, a)).toEqual(["B", "Pocket"]);
    expect(reads(set, b)).toEqual(["A", "Pocket"]);
  });

  test("a phone with two keys is one in the reading, and lets nobody in by it", async () => {
    const [a, b, p, q, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(a, 0, rec(p, "Phone", "phone"), 0), signIn(b, 0, rec(q, "Phone", "phone"), 0)], outs: [] });
    set.same = [signSame(b, 0, [{ device: p.id, gen: 0 }, { device: q.id, gen: 0 }]), signSame(a, 0, [{ device: p.id, gen: 0 }, { device: x.id, gen: 0 }])];
    expect(reads(set, a)).toEqual(["B", "Phone", "Phone"]);
    for (const k of [a, b]) expect(readGroup(set, k.id).phones).toEqual([[p.id, q.id].sort()]);
    // Said by one that doesn't belong, it is nothing.
    expect(readGroup({ ...set, same: [signSame(x, 0, [{ device: p.id, gen: 0 }, { device: q.id, gen: 0 }])] }, a.id).phones).toEqual([]);
  });

  test("in a full set a removal goes on counting when the one that signed it is out itself, and a removed one's many ins push nothing out", async () => {
    const [a, b, c, d] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    // A let B in, B removed C, D removed B and keeps B's removal of C.
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(a, "A", d, "D"));
    set.outs.push(removal(b, c, set));
    set.outs.push(removal(d, b, set));
    const was = [a, d].map((k) => reads(set, k));
    expect(was).toEqual([["D"], ["A"]]);
    // C, out, goes on signing: computers nobody else knows, each in many stays.
    const x = await makeDeviceKey();
    for (let gen = 1; gen <= 1100; gen++) set.ins.push(signIn(c, 0, rec(x, "X"), gen));
    const counted = readGroup(set, a.id).counts;
    expect(tidy(set, a.id)).toBe(true);
    expect(set.ins).toHaveLength(1024);
    expect(set.outs).toHaveLength(2);
    expect([...counted].every((id) => [...set.ins, ...set.outs].some((s) => statementId(s) === id))).toBe(true);
    // Tidied again, as at every later word, it reads the same.
    for (let n = 0; n < 3; n++) { for (let gen = 1; gen <= 400; gen++) set.ins.push(signIn(c, 0, rec(x, "Y"), gen + n * 400)); tidy(set, a.id); }
    expect(members(set, a)).toEqual(["D"]);
  });

  test("a phone renamed over and over leaves room for the others' statements", async () => {
    const [a, b, c, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(b, "B", c, "C"));
    for (let rev = 0; rev < 1100; rev++) set.ins.push(signIn(a, 0, rec(p, `Phone ${rev}`, "phone"), 0, rev));
    set.outs.push(removal(c, p, set));
    const was = reads(set, a);
    expect(was).toEqual(["B", "C"]);
    tidy(set, a.id);
    expect(set.ins).toHaveLength(1024);
    expect(members(set, a)).toEqual(was);
  });

  test("the row goes with both keys, also when the removal of one is heard after the two were said to be one; a key paired again is back alone", async () => {
    const [a, b, p, q] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(a, 0, rec(p, "Phone", "phone"), 0), signIn(b, 0, rec(q, "Phone", "phone"), 0)], outs: [] });
    set.same = [signSame(a, 0, [{ device: p.id, gen: 0 }, { device: q.id, gen: 0 }])];
    set.outs.push(removal(b, p, { ...set, same: [] }));
    for (const k of [a, b]) {
      const r = readGroup(set, k.id);
      expect([...r.members.values()].filter((d) => d.kind === "phone")).toEqual([]);
      expect([r.gone.has(p.id), r.gone.has(q.id), r.phones]).toEqual([true, true, []]);
    }
    set.ins.push(signIn(a, 0, rec(q, "Phone", "phone"), 3, 0, outsOf(set, q.id)));
    expect([...readGroup(set, b.id).members.keys()].sort()).toEqual([a.id, q.id].sort());
  });

  // One set of vectors for this reading and the phones' own (native/phone-core). Made by `MOSS_UPDATE_VECTORS=1`, else only read.
  test("the vectors both readings share hold", async () => {
    const FILE = join(import.meta.dir, "belong-vectors.json");
    if (process.env.MOSS_UPDATE_VECTORS === "1" || !existsSync(FILE)) {
      const k = { a: await makeDeviceKey(), b: await makeDeviceKey(), c: await makeDeviceKey(), d: await makeDeviceKey(), p: await makeDeviceKey(), q: await makeDeviceKey(), x: await makeDeviceKey() };
      const { a, b, c, d, p, q, x } = k;
      const phone = (by: DeviceKey, who: DeviceKey, name = "Phone", gen = 0, rev = 0) => ({ ins: [signIn(by, 0, rec(who, name, "phone"), gen, rev)], outs: [] });
      const cases: { name: string; self: DeviceKey; set: GroupSet; after: string[] }[] = [];
      const add = (name: string, set: GroupSet, ...selves: DeviceKey[]) => { for (const self of selves) cases.push({ name, self, set: structuredClone(set), after: [] }); };
      const two = all(paired(a, "A", b, "B"), paired(c, "C", d, "D"), phone(d, p));
      add("two groups that never paired", two, a, d);
      add("two groups that paired are one", all(two, paired(b, "B", c, "C")), a, d);
      add("one nobody confirmed", all(paired(a, "A", b, "B"), { ins: [signIn(x, 0, rec(a, "A"), 0)], outs: [] }), a);
      add("a phone lets nobody in", all(paired(a, "A", b, "B"), phone(b, p), { ins: [signIn(p, 0, rec(x, "X"), 0)], outs: [] }), a);
      const star = all(paired(a, "A", b, "B"), paired(b, "B", c, "C"), phone(b, p));
      add("what a removed one had brought in stays by the remover's word", also(star, removal(a, b, star)), a, b, c);
      add("one a removed device brings in later", also(all(star, paired(b, "B", x, "X")), removal(a, b, star)), a, c);
      const ring = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"), paired(c, "C", d, "D"));
      add("two that removed each other", also(ring, removal(a, b, ring), removal(b, a, ring)), a, b, c, d);
      add("three that removed each other in a ring", also(ring, removal(a, b, ring), removal(b, c, ring), removal(c, a, ring)), a, b, c, d);
      add("one that left", also(star, removal(b, b, star)), a, b, c);
      const cut = also(ring, removal(a, b, ring));
      add("one paired again after a removal", { ...cut, ins: [...cut.ins, signIn(c, 0, rec(b, "B"), 77, 0, outsOf(cut, b.id))] }, a, c);
      add("one told with another number, and a removal", also({ ...ring, ins: [...ring.ins, signIn(c, 0, rec(b, "B"), 2_000_000_000)] }, removal(a, b, ring)), a, c, d);
      add("a phone's latest name", all(paired(a, "A", b, "B"), phone(a, p), phone(b, p, "Pocket", 0, 1)), a, b);
      add("a stranger's words", { ...all(star, { ins: [signIn(x, 0, rec(p, "Phone"), 0), signIn(p, 0, rec(d, "D"), 0), signIn(x, 0, rec(d, "D"), 5)], outs: [signOut(x, 0, b.id, 0, [], [])] }), same: [signSame(x, 0, [{ device: p.id, gen: 0 }, { device: q.id, gen: 0 }])] }, a, c);
      // Read from a phone that was paired with B alone: B let A and C in, and A removes it.
      const seen1 = also(star, removal(a, b, star));
      const own: GroupSet = { ins: [signIn(p, 0, rec(b, "B"), 0)], outs: [] };
      add("from a phone, the one it was paired with", all(star, own), p);
      add("from a phone, that one removed by one it had let in", all(seen1, own), p);
      const pair = { ...all(paired(a, "A", b, "B"), phone(a, p), phone(b, q)), same: [signSame(a, 0, [{ device: p.id, gen: 0 }, { device: q.id, gen: 0 }])] };
      add("one phone with two keys", pair, a, b);
      add("one of its keys removed", also(pair, removal(b, p, { ...pair, same: [] })), a, b);
      const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
      const seen: Uint8Array[] = [];
      const spy = { id: a.id, publicKeyBase64: a.publicKeyBase64, sign: (u: Uint8Array) => { seen.push(u); return a.sign(u); } } as unknown as DeviceKey;
      const statements = { in: signIn(spy, 2, { ...rec(p, "Phone", "phone"), os: "ios", app: "moss" }, 1, 3, [statementId({ sig: a.publicKeyBase64 })]), out: signOut(spy, 2, p.id, 1, [b.id], [statementId({ sig: c.publicKeyBase64 })]), same: signSame(spy, 2, [{ device: p.id, gen: 1 }, { device: q.id, gen: 0 }]) };
      writeFileSync(FILE, `${JSON.stringify({
        v: 2,
        bytes: { in: { statement: statements.in, hex: hex(seen[0]!) }, out: { statement: statements.out, hex: hex(seen[1]!) }, same: { statement: statements.same, hex: hex(seen[2]!) }, samePhone: { to: a.id, caller: p.id, other: q.id, hex: hex(samePhoneBytes(a.id, p.id, q.id)) }, replacesPhone: { to: a.id, caller: p.id, old: q.id, hex: hex(replacesPhoneBytes(a.id, p.id, q.id)) } },
        cases: cases.map(({ name, self, set, after }) => { const r = readGroup(set, self.id, { after }); return { name, self: self.id, after, set: { ins: set.ins, outs: set.outs, same: set.same ?? [] }, members: [...r.members.keys()].sort(), selfOut: r.selfOut, phones: r.phones, counts: [...r.counts].sort() }; }),
      }, null, 1)}\n`);
    }
    const file = JSON.parse(readFileSync(FILE, "utf8")) as { bytes: { samePhone: { to: string; caller: string; other: string; hex: string }; replacesPhone: { to: string; caller: string; old: string; hex: string } }; cases: { name: string; self: string; after: string[]; set: GroupSet; members: string[]; selfOut: boolean; phones: string[][]; counts: string[] }[] };
    expect(file.cases.length).toBeGreaterThan(20);
    for (const c of file.cases) {
      const set = empty();
      mergeSets(set, c.set);
      expect([c.name, set.ins.length, set.outs.length, set.same?.length ?? 0]).toEqual([c.name, c.set.ins.length, c.set.outs.length, c.set.same!.length]);
      const r = readGroup(set, c.self, { after: c.after });
      expect([c.name, [...r.members.keys()].sort(), r.selfOut, r.phones, [...r.counts].sort()]).toEqual([c.name, c.members, c.selfOut, c.phones, c.counts]);
    }
    const s = file.bytes.samePhone;
    expect(Buffer.from(samePhoneBytes(s.to, s.caller, s.other)).toString("hex")).toBe(s.hex);
    const n = file.bytes.replacesPhone;
    expect(Buffer.from(replacesPhoneBytes(n.to, n.caller, n.old)).toString("hex")).toBe(n.hex);
  });
});
