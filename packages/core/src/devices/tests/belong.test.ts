// The one reading of who belongs (devices/belong.ts): a device paired with one member belongs for all of them, one nobody
// confirmed doesn't, and one that was removed or left is out, with everything it signed from then on, whatever order the
// statements come in.
import { describe, expect, test } from "bun:test";
import type { DeviceKey } from "../../identity/device-key";
import { makeDeviceKey } from "../../links/testing";
import { type BelongRecord, type GroupSet, mergeSets, putIn, readGroup, signIn, signOut, stayOf } from "../belong";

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
    set.outs.push(signOut(a, 0, b.id, 0, [b.id, c.id, p.id], []));
    expect(reads(set, a)).toEqual(["C", "Phone"]);
    expect(reads(set, c)).toEqual(["A", "Phone"]);
    expect(readGroup(set, b.id).selfOut).toBe(true);
  });

  test("a device a removed one brings in after its removal is not in, also where the removal is heard late", async () => {
    const [a, b, c, x] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"));
    const removal = signOut(a, 0, b.id, 0, [c.id], []);
    // C hasn't heard: B brings X in there.
    mergeSets(set, paired(b, "B", x, "X"));
    expect(reads(set, c)).toEqual(["A", "B", "X"]);
    set.outs.push(removal);
    expect(reads(set, c)).toEqual(["A"]);
    expect(reads(set, a)).toEqual(["C"]);
  });

  test("a removal a removed device signs after its own removal counts for nothing; one it signed before, which the others had heard, stays", async () => {
    const [a, b, c, d] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"), paired(b, "B", d, "D"));
    const before = signOut(b, 0, d.id, 0, [a.id, c.id], []);
    const after = signOut(b, 0, c.id, 0, [a.id], [{ device: d.id, gen: 0 }]);
    set.outs.push(before, signOut(a, 0, b.id, 0, [c.id], [{ device: d.id, gen: 0 }]), after);
    expect(reads(set, a)).toEqual(["C"]);
    expect(reads(set, c)).toEqual(["A"]);
  });

  test("two devices that removed each other are both out, and the rest stay", async () => {
    const [a, b, c, d] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"), paired(b, "B", c, "C"), paired(c, "C", d, "D"));
    set.outs.push(signOut(a, 0, b.id, 0, [c.id, d.id], []), signOut(b, 0, a.id, 0, [c.id, d.id], []), signOut(b, 0, d.id, 0, [c.id], []));
    expect(reads(set, c)).toEqual(["D"]);
    expect(reads(set, d)).toEqual(["C"]);
  });

  test("a device that leaves is out by its own word, and what it brought in stays", async () => {
    const [a, b, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(b, 0, rec(p, "Phone", "phone"), 0)], outs: [] });
    set.outs.push(signOut(b, 0, b.id, 0, [a.id, p.id], []));
    expect(reads(set, a)).toEqual(["Phone"]);
  });

  test("a removed device is back only by a new pairing: the same statement again, or another member's old one, changes nothing", async () => {
    const [a, b, c] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), paired(a, "A", c, "C"));
    set.outs.push(signOut(a, 0, b.id, 0, [c.id], []));
    // C was paired with B too, and was off when B was removed.
    mergeSets(set, paired(c, "C", b, "B"));
    expect(reads(set, a)).toEqual(["C"]);
    const next = stayOf(set, b.id).next;
    expect(next).toBe(1);
    putIn(set, signIn(c, 0, rec(b, "B"), next));
    expect(reads(set, a)).toEqual(["B", "C"]);
    // What it signed in the stay that ended is still nothing.
    const x = await makeDeviceKey();
    putIn(set, signIn(b, 0, rec(x, "X"), 0));
    expect(reads(set, a)).toEqual(["B", "C"]);
    putIn(set, signIn(b, 1, rec(x, "X"), 0));
    expect(reads(set, a)).toEqual(["B", "C", "X"]);
  });

  test("a removal names the stay it ends: it doesn't end the one after", async () => {
    const [a, b, c] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", c, "C"), { ins: [signIn(a, 0, rec(b, "B"), 1)], outs: [signOut(c, 0, b.id, 0, [a.id], [])] });
    expect(reads(set, a)).toEqual(["B", "C"]);
  });

  test("a phone's new name is the latest one a member gave it", async () => {
    const [a, b, p] = [await makeDeviceKey(), await makeDeviceKey(), await makeDeviceKey()];
    const set = all(paired(a, "A", b, "B"), { ins: [signIn(a, 0, rec(p, "Phone", "phone"), 0), signIn(b, 0, rec(p, "Pocket", "phone"), 0, 1)], outs: [] });
    expect(reads(set, a)).toEqual(["B", "Pocket"]);
    expect(reads(set, b)).toEqual(["A", "Pocket"]);
  });
});
