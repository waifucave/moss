// Temporary: where the Mochi Maker project row's time goes.
import { afterAll, beforeAll } from "bun:test";
import * as fsp from "node:fs/promises";
import { MossFence } from "../../../packages/core/src/fence/fence";

const sums = new Map<string, { n: number; ms: number }>();
const add = (k: string, ms: number) => { const s = sums.get(k) ?? { n: 0, ms: 0 }; s.n++; s.ms += ms; sums.set(k, s); };
let began = 0;
beforeAll(async () => {
  const fenced = MossFence.prototype.fencedSet;
  MossFence.prototype.fencedSet = function (this: MossFence, ...a: never[]) {
    const t = performance.now();
    try { return fenced.apply(this, a); } finally { add("the fenced set, made anew for each grant look", performance.now() - t); }
  } as typeof fenced;
  const h = await fsp.open(import.meta.path, "r"), proto = Object.getPrototypeOf(h), sync = proto.sync;
  proto.sync = async function () { const t = performance.now(); try { return await sync.call(this); } finally { add("flushes (FileHandle.sync)", performance.now() - t); } };
  await h.close();
  began = performance.now();
});
afterAll(() => {
  console.log(`row total ${(performance.now() - began).toFixed(0)} ms`);
  for (const [k, s] of sums) console.log(`  ${k}: ${s.ms.toFixed(0)} ms in ${s.n}`);
});
