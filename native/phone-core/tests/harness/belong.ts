// What the engine's own reading of who belongs (packages/core/src/devices/belong.ts) makes of many groups, printed as one JSON object:
// tests/belong.rs reads each with the phone core and requires the same answer. The groups are made up from a fixed start, so every run has the
// same ones; the keys are made from fixed numbers and are nobody's.
import { join, resolve } from "node:path";

const core = join(resolve(import.meta.dir, "../../../.."), "packages/core/src");
const { mergeSets, outsOf, readGroup, signIn, signOut, signSame, statementId, tidy } = await import(join(core, "devices/belong"));
const { DeviceKey } = await import(join(core, "identity/device-key"));
const { ed25519FromSeed } = await import(join(core, "identity/keys"));

let state = 20261224;
const next = (n: number): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * n);
};
const some = <T>(l: readonly T[], part: number): T[] => l.filter(() => next(100) < part);

const names = ["Studio", "Laptop", "Server", "Desk", "Phone two", "Phone ü", "Stranger", "Stranger's"];
const keys = await Promise.all(names.map((_, i) => DeviceKey.fromKey(ed25519FromSeed(new Uint8Array(32).fill(i + 1)))));
const [second, phone, stranger] = [4, 5, 6];
const isPhone = (i: number): boolean => i === phone || i === second;
const record = (i: number, name = names[i]!, kind = isPhone(i) ? "phone" : i === 2 ? "server" : "desktop") => ({
  id: keys[i].id, name, kind, runsCore: kind !== "phone", publicKey: keys[i].publicKeyBase64,
  ...(kind === "phone"
    ? { os: "ios", app: "moss", ...(i === second && next(3) === 0 ? { phoneParent: keys[phone].id } : {}), answerKey: { publicKey: keys[0].publicKeyBase64, held: "secure-enclave" } }
    : i === 1 ? { os: "macos", computer: name, hasDisplay: true } : {}),
});
type Set = { ins: { key: string; sig: string }[]; outs: { key: string; sig: string; device: string }[]; same: { key: string; sig: string }[] };

const groups: unknown[] = [];
for (let g = 0; g < 900; g++) {
  const n = 3 + next(4);
  const who = [phone, ...Array.from({ length: 5 }, (_, i) => i)].slice(0, n);
  // Most groups are the plain ones a person makes; a stay's name is only a name, so in the others it is any.
  const gens = g % 3 === 0 ? [0, 1 + next(2 ** 31 - 2)] : [0];
  const stay = (): number => gens[next(gens.length)]!;
  const strangers = g % 2 === 0;
  const all: Set = { ins: [], outs: [], same: [] };
  const signedBy = (i: number): { sig: string; key: string }[] => [...all.ins, ...all.outs, ...all.same].filter((s) => s.key === keys[i].publicKeyBase64);
  const takeOut = (a: number, b: number): void => {
    all.outs.push(signOut(keys[a], stay(), keys[b].id, stay(), some(who, 60).map((i) => keys[i].id), some(signedBy(b), 60).map(statementId)));
  };
  const letIn = (a: number, b: number): void => {
    all.ins.push(signIn(keys[a], stay(), record(b, next(6) === 0 ? `${names[b]} 2` : names[b]), stay(), next(6) === 0 ? 1 + next(3) : 0, some(outsOf(all, keys[b].id), 70)));
  };
  // Pairings and removals in any order: what comes after a removal may name it, or not.
  for (let k = 0; k < 2 * n + next(2 * n); k++) {
    const [a, b] = [who[next(n)]!, who[next(n)]!];
    if (next(5) === 0) takeOut(a, next(5) === 0 ? a : b);
    else if (a !== b) {
      letIn(a, b);
      if (next(3) > 0) letIn(b, a);
    }
  }
  if (who.includes(second) && next(2) === 0) all.same.push(signSame(keys[who[next(n)]!], stay(), [{ device: keys[phone].id, gen: stay() }, { device: keys[second].id, gen: stay() }]));
  if (strangers) {
    for (let k = 0; k < 6; k++) {
      const [a, b] = [stranger + next(2), next(names.length)];
      // Also a phone of the person's under its own key as a computer, in the stays it really had.
      if (a !== b) all.ins.push(signIn(keys[a], stay(), record(b, names[b], "desktop"), stay(), next(3), some(outsOf(all, keys[b].id), 70)));
      if (next(2) === 0) takeOut(a, next(names.length));
    }
    all.same.push(signSame(keys[stranger], 0, [{ device: keys[phone].id, gen: 0 }, { device: keys[0].id, gen: 0 }]));
  }
  // More than there is room for, now and then: a stranger's many, one member's many renames, or what a removed one signed of made-up stays.
  if (g % 150 === 0) {
    const kind = (g / 150) % 3;
    const signer = kind === 0 ? stranger : kind;
    if (kind === 2) all.outs.push(signOut(keys[0], 0, keys[2].id, 0, who.map((i) => keys[i].id), signedBy(2).map(statementId)));
    for (let k = 0; k < 1100; k++) all.ins.push(kind === 1 ? signIn(keys[0], 0, record(1), 0, k + 4) : signIn(keys[signer], 0, record(kind === 2 ? 3 : 1), k));
  }
  const inTwo: Set[] = [{ ins: all.ins.slice(0, 1024), outs: all.outs, same: all.same }, { ins: all.ins.slice(1024), outs: [], same: [] }];
  const merged = (skip?: string): Set => {
    const m: Set = { ins: [], outs: [], same: [] };
    for (const part of inTwo) mergeSets(m, { ins: part.ins.filter((s) => s.key !== skip), outs: part.outs.filter((s) => s.key !== skip), same: part.same.filter((s) => s.key !== skip) });
    return m;
  };
  const read = (me: number, set: Set, mine = 0) => {
    const r = readGroup(set, keys[me].id);
    const full = set.ins.length > 1024;
    tidy(set, keys[me].id);
    return {
      members: [...r.members.values()].map((d: { id: string; name: string }) => [d.id, d.name]).sort(),
      selfOut: r.selfOut, gone: [...r.gone].sort(), kept: full && mine > 0 ? null : [set.ins.length - mine, set.outs.length, set.same.length],
    };
  };
  // On the phone, what the person paired there is an in of its own, and nothing else signed with its key counts. The engine reads it as one the phone signed.
  const own = some(who.filter((i) => !isPhone(i)), 40).map((i) => ({ i, stay: stay(), after: some(outsOf(all, keys[i].id), 60).sort() }));
  const held = merged(keys[phone].publicKeyBase64);
  mergeSets(held, { ins: own.map((o) => signIn(keys[phone], 0, record(o.i), o.stay, 0, o.after)) });
  groups.push({
    sets: inTwo,
    readings: who.filter((i) => i !== phone).map((i) => ({ me: keys[i].id, own: [], ...read(i, merged()) })),
    phone: { me: keys[phone].id, own: own.map((o) => ({ id: keys[o.i].id, stay: o.stay, after: o.after })), ...read(phone, held, own.length) },
  });
}
console.log(JSON.stringify({ groups }));
