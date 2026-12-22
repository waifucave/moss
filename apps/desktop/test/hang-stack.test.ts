import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { HANG_STACK_WORKER, markEmits, readRing, RING_SLOTS, startHangStack, traceMark } from "../src/main/hang-stack";

test("the watch's worker source is valid JavaScript as an eval worker runs it (no top-level return: that once stopped it starting)", () => {
  expect(() => new Function("require", HANG_STACK_WORKER)).not.toThrow();
  expect(HANG_STACK_WORKER.trimStart().startsWith("(() => {")).toBe(true);
});

test("the worker says each outcome a stall can have: a stack, a pause that didn't land, the loop running again", () => {
  for (const said of ["JavaScript stack", "blocked outside JavaScript", "ran its event loop again", "could not attach"]) expect(HANG_STACK_WORKER).toContain(said);
});

test("the ring keeps the main thread's newest marks, before and after each emit with its name and an IPC message's channel only", () => {
  class NoWorker { unref(): void {} }
  startHangStack({ file: "/dev/null", Worker: NoWorker as never, log: () => {} });
  const e = new EventEmitter();
  markEmits(e, "wc7");
  e.on("ipc-message", () => traceMark("inside"));
  e.emit("ipc-message", { secret: "x" }, "layer:unmount", "argument-not-kept");
  const tail = readRing(3).map((l) => l.replace(/^\d+ /, ""));
  expect(tail).toEqual(["before wc7.ipc-message layer:unmount", "inside", "after wc7.ipc-message layer:unmount"]);
  expect(readRing(3).join(" ")).not.toContain("argument-not-kept");
  for (let i = 0; i < RING_SLOTS + 5; i++) traceMark(`m${i}`);
  expect(readRing(1)[0]).toEndWith(`m${RING_SLOTS + 4}`);
});
