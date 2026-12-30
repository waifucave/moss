import { expect, test } from "bun:test";
import { loadFailure, loadNotice, LOADING } from "../../src/local-model/load-status";

test("a local model taking time to answer says why once and a cloud model stays quiet", () => {
  const notes: string[] = [];
  let fire = () => {};
  const wait = (fn: () => void) => { fire = fn; return () => { fire = () => {}; }; };
  const show = () => notes.push(LOADING);
  loadNotice("anthropic/example", show, wait);
  fire();
  expect(notes).toEqual([]);
  const done = loadNotice("ollama-local/example", show, wait);
  fire();
  done();
  fire();
  expect(notes).toEqual([LOADING]);
  loadNotice("local/small", show, wait)();
  fire();
  expect(notes).toEqual([LOADING]);
});

test("each local refusal says what to change and other failures keep their own wording", () => {
  expect(loadFailure("local_model_window_too_small")).toContain("longer context");
  expect(loadFailure("local_model_load_failed")).toContain("smaller model");
  expect(loadFailure("model_not_found")).toBeUndefined();
});
