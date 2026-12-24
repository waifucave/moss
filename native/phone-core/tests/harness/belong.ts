// What the engine's own reading of who belongs (packages/core/src/devices/belong.ts) makes of many groups, printed as one JSON object:
// tests/belong.rs reads each with the phone core and requires the same answer. The groups are made up from a fixed start, so every run has the
// same ones; the keys are made from fixed numbers and are nobody's.
import { join, resolve } from "node:path";

const core = join(resolve(import.meta.dir, "../../../.."), "packages/core/src");
const { mergeSets, readGroup, signIn, signOut, stayOf } = await import(join(core, "devices/belong"));
const { DeviceKey } = await import(join(core, "identity/device-key"));
const { ed25519FromSeed } = await import(join(core, "identity/keys"));

let state = 20261224;
const next = (n: number): number => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * n);
};
const some = <T>(l: readonly T[], part: number): T[] => l.filter(() => next(100) < part);

const names = ["Studio", "Laptop", "Server", "Desk", "Tower", "Phone ü"];
const keys = await Promise.all(names.map((_, i) => DeviceKey.fromKey(ed25519FromSeed(new Uint8Array(32).fill(i + 1)))));
const phone = names.length - 1;
const record = (i: number, name = names[i]!) => ({
  id: keys[i].id, name, kind: i === phone ? "phone" : i === 2 ? "server" : "desktop", runsCore: i !== phone, publicKey: keys[i].publicKeyBase64,
  ...(i === phone ? { os: "ios", app: "moss", answerKey: { publicKey: keys[0].publicKeyBase64, held: "secure-enclave" } } : i === 1 ? { os: "macos", computer: name, hasDisplay: true } : {}),
});

const groups: unknown[] = [];
for (let g = 0; g < 600; g++) {
  const n = 3 + next(4);
  const who = Array.from({ length: n }, (_, i) => (i === n - 1 ? phone : i));
  const set = { ins: [] as unknown[], outs: [] as { device: string; gen: number }[] };
  // Stays past the first only in every third group, so that most of them are the plain ones a person makes.
  const stay = (): number => (g % 3 === 0 ? next(2) : 0);
  for (let k = 0; k < n + next(2 * n); k++) {
    const [a, b] = [who[next(n)]!, who[next(n)]!];
    if (a === b) continue;
    set.ins.push(signIn(keys[a], stay(), record(b, next(6) === 0 ? `${names[b]} 2` : names[b]), stay(), next(6) === 0 ? 1 : 0));
    if (next(3) > 0) set.ins.push(signIn(keys[b], stay(), record(a), stay()));
  }
  for (let k = 0; k < next(5); k++) {
    const a = who[next(n)]!;
    const b = next(5) === 0 ? a : who[next(n)]!;
    set.outs.push(signOut(keys[a], stay(), keys[b].id, stay(), some(who, 60).map((i) => keys[i].id), some(set.outs, 50).map((o) => ({ device: o.device, gen: o.gen }))));
  }
  const merged = { ins: [], outs: [] };
  mergeSets(merged, set);
  const read = (me: number, all: typeof merged) => {
    const r = readGroup(all, keys[me].id);
    return {
      members: [...r.members.values()].map((d: { id: string; name: string }) => [d.id, d.name]).sort(),
      selfOut: r.selfOut, gone: [...r.gone].sort(),
    };
  };
  // On the phone, what the person paired there is an in of its own, and nothing else signed with its key counts. The engine reads it as one the phone signed.
  const own = some(who.filter((i) => i !== phone), 40).map((i) => ({ i, stay: stay() }));
  const others = <T extends { key: string }>(l: T[]): T[] => l.filter((s) => s.key !== keys[phone].publicKeyBase64);
  const held = { ins: others(merged.ins as { key: string }[]), outs: others(merged.outs as { key: string }[]) };
  mergeSets(held, { ins: own.map((o) => signIn(keys[phone], 0, record(o.i), o.stay)), outs: [] });
  groups.push({
    set,
    readings: who.filter((i) => i !== phone).map((i) => ({ me: keys[i].id, own: [], ...read(i, merged) })),
    phone: { me: keys[phone].id, own: own.map((o) => ({ id: keys[o.i].id, stay: o.stay })), ...read(phone, held) },
    stays: who.map((i) => [keys[i].id, stayOf(merged, keys[i].id)]),
  });
}
console.log(JSON.stringify({ groups }));
