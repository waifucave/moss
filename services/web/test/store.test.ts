// The page's store on a stand-in IndexedDB that ends each transaction the way the test says: a write the browser gives
// up at its end (no room left) has no failing request of its own, only an aborted transaction.
import { afterEach, describe, expect, test } from "bun:test";

import type { PairRecord } from "../src/app";
import { IndexedDbStore } from "../src/store";

type Ending = "complete" | "error" | "abort";

function standIn(ending: Ending): { closed: number } {
  const state = { closed: 0 };
  const tx: Record<string, unknown> = {
    error: ending === "complete" ? null : new Error("no room left"),
    objectStore: () => ({ put: () => ({ result: undefined }), getAll: () => ({ result: [] }), delete: () => ({ result: undefined }) }),
  };
  const db = { transaction: () => (setTimeout(() => (tx[`on${ending}`] as (() => void) | undefined)?.(), 0), tx), close: () => void state.closed++ };
  (globalThis as { indexedDB?: unknown }).indexedDB = {
    open: () => {
      const request: Record<string, unknown> = { result: db };
      setTimeout(() => (request.onsuccess as () => void)(), 0);
      return request;
    },
  };
  return state;
}

const soon = <T>(p: Promise<T>): Promise<unknown> => Promise.race([p.then(() => "kept", (e: unknown) => e), new Promise((r) => setTimeout(() => r("still waiting"), 200))]);
const record = { pair: "made-up-pair" } as unknown as PairRecord;

afterEach(() => void delete (globalThis as { indexedDB?: unknown }).indexedDB);

describe("the page's store", () => {
  test("a write that is kept answers, and one that fails says so", async () => {
    standIn("complete");
    expect(await soon(new IndexedDbStore().put(record))).toBe("kept");
    standIn("error");
    expect(await soon(new IndexedDbStore().put(record))).toBeInstanceOf(Error);
  });

  test("a write the browser gives up at its end fails too, and the database is closed: it does not wait for ever", async () => {
    const state = standIn("abort");
    expect(await soon(new IndexedDbStore().put(record))).toBeInstanceOf(Error);
    expect(state.closed).toBe(1);
  });
});
