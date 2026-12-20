// A file copied to another computer is reported only when all of it is on that computer's disk: the destination starts flushing while the file
// still arrives (every 64 MiB, not awaited), and the copy ends only after every one of those flushes and the last one. A flush that fails fails the
// copy, and the file is never put in place.
import { afterEach, describe, expect, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { flushOf } from "../../src/tree/transfer";
import { Cluster, until } from "./cluster-support";

const USER = { kind: "user", client: "app" } as const;
let cluster: Cluster;
const real = flushOf.sync;
afterEach(() => {
  flushOf.sync = real;
  cluster?.close();
});

async function two() {
  cluster = new Cluster();
  const studio = await cluster.add("Studio");
  const laptop = await cluster.add("Laptop1");
  await studio.node.registry.setLevel("Studio", "automatic", { via: "terminal" });
  await laptop.node.registry.setLevel("Laptop1", "automatic", { via: "terminal" });
  await cluster.join();
  await until(() => studio.node.registry.get("Laptop1")?.level === "automatic" && laptop.node.registry.get("Studio")?.level === "automatic", 5000, "both environments at fully automatic");
  return { studio, laptop };
}

/** A file of `mib` MiB (one repeated block, in 1 MiB writes). */
function bigFile(path: string, mib: number): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const block = new Uint8Array(1024 * 1024).fill(7);
  const fd = openSync(path, "w");
  try { for (let i = 0; i < mib; i++) writeSync(fd, block); } finally { closeSync(fd); }
}

describe("the flush of a copied file", () => {
  test("it starts while the file arrives, and the copy still ends with every byte on the disk", async () => {
    const { studio, laptop } = await two();
    bigFile(join(studio.home, "big.bin"), 150);
    let calls = 0;
    flushOf.sync = (fh) => { calls++; return real(fh); };
    await studio.node.tree.copy("home/Studio/big.bin", "home/Laptop1/big.bin", { as: USER, level: "automatic" });
    // Two started on the way (at 64 and 128 MiB), then the last one.
    expect(calls).toBe(3);
    expect(statSync(join(laptop.home, "big.bin")).size).toBe(150 * 1024 * 1024);
  }, 60_000);

  test("a flush that fails on the way fails the copy, and nothing is put in place", async () => {
    const { studio, laptop } = await two();
    bigFile(join(studio.home, "big.bin"), 70);
    let calls = 0;
    flushOf.sync = (fh) => (++calls === 1 ? Promise.reject(new Error("the disk refused the flush")) : real(fh));
    const failed = await studio.node.tree.copy("home/Studio/big.bin", "home/Laptop1/big.bin", { as: USER, level: "automatic" }).then(() => false, () => true);
    expect(failed).toBe(true);
    expect(existsSync(join(laptop.home, "big.bin"))).toBe(false);
    expect(readdirSync(laptop.home).filter((n) => n !== ".moss")).toEqual([]);
  }, 60_000);

  test("the last flush failing fails the copy as well, for a file under 64 MiB", async () => {
    const { studio, laptop } = await two();
    bigFile(join(studio.home, "small.bin"), 3);
    flushOf.sync = () => Promise.reject(new Error("the disk refused the flush"));
    const failed = await studio.node.tree.copy("home/Studio/small.bin", "home/Laptop1/small.bin", { as: USER, level: "automatic" }).then(() => false, () => true);
    expect(failed).toBe(true);
    expect(existsSync(join(laptop.home, "small.bin"))).toBe(false);
  }, 60_000);
});
