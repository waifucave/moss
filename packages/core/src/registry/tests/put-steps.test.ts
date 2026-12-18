// A scan's put is named inside, for the loop watch: which part of it held the loop shows in the log.
import { describe, expect, test } from "bun:test";
import { catalogPointDecl } from "@waifucave/moss-plugin-sdk";
import type { Manifest } from "../../contracts/sdk-types";
import { observeNamedSteps } from "../../loop-watch";
import { PUT_STEPS, RegistryCore } from "../core";
import { memoryRegistryStore } from "../state";

const m = (name: string): Manifest => ({ manifest: 1, name });

describe("registry: put names its parts", () => {
  test("registry: put names its save, its compute and its listeners, in the order they run", () => {
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    try {
      reg.putAll([{ id: "a", manifest: m("A"), treeHash: "sha256:a", approved: true }, { id: "b", manifest: m("B"), treeHash: "sha256:b", approved: true }]);
    } finally {
      stop();
    }
    expect(names.filter((n) => n.startsWith("registry: put:"))).toEqual([
      "registry: put: gather the plugins",
      "registry: put: save the state",
      "registry: put: compute",
      "registry: put: tell the listeners",
    ]);
    expect([...Object.values(PUT_STEPS)] as string[]).toEqual(names.filter((n) => n.startsWith("registry: put:")));
    expect(reg.list().map((r) => r.id).sort()).toEqual(["a", "b"]);
  });

  test("each listener's call in the put's tell is its own step, named by where it was added", () => {
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
    let told = 0;
    const offA = reg.watch(() => told++);
    const offB = reg.watchRecords(() => told++);
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    try {
      reg.putAll([{ id: "a", manifest: m("A"), treeHash: "sha256:a", approved: true }]);
    } finally {
      stop();
      offA();
      offB();
    }
    expect(told).toBeGreaterThanOrEqual(2);
    const tells = names.filter((n) => n.startsWith(`${PUT_STEPS.tell}: `));
    // This file and the line of each `watch` above.
    expect(tells).toContain(`${PUT_STEPS.tell}: registry/tests/put-steps.test.ts:34`);
    expect(tells).toContain(`${PUT_STEPS.tell}: registry/tests/put-steps.test.ts:35`);
  });

  test("any other change of the registry runs as before, with no put name", () => {
    const reg = new RegistryCore({ catalog: catalogPointDecl, store: memoryRegistryStore() });
    reg.putAll([{ id: "a", manifest: m("A"), treeHash: "sha256:a", approved: true }]);
    const names: string[] = [];
    const stop = observeNamedSteps((n) => names.push(n));
    try {
      reg.remove("a");
    } finally {
      stop();
    }
    expect(names.filter((n) => n.startsWith("registry: put:"))).toEqual([]);
    expect(reg.list()).toEqual([]);
  });
});
