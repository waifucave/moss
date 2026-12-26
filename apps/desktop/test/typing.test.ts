// Whether somebody is typing in a document (the SDK's typing.ts): the window isn't loaded anew under them.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, beforeEach, expect, jest, test } from "bun:test";

GlobalRegistrator.register();
const { BOX_LONGEST_MS, BOX_MS, FIELD_MS, LOOK_MS, TEXT_MS, watchTyping } = await import("../../../packages/plugin-sdk/src/ui/typing");
afterAll(async () => { jest.useRealTimers(); await GlobalRegistrator.unregister(); });

let told: boolean[] = [];
watchTyping((on) => told.push(on));
const $ = (q: string) => document.querySelector<HTMLElement>(q)!;
const key = (q: string, type = "input") => $(q).dispatchEvent(new Event(type, { bubbles: true }));
jest.useFakeTimers();
beforeEach(() => {
  document.body.innerHTML = "";
  jest.advanceTimersByTime(LOOK_MS);
  document.body.innerHTML = `<textarea id="message" data-moss-types-on="message:s1"></textarea><input id="name"><input id="find" type="search"><input id="secret" type="password"><textarea id="text"></textarea><textarea id="terminal" style="opacity:0">ls</textarea><div id="rich" contenteditable="true"></div><input id="tick" type="checkbox"><button id="go">Go</button>`;
  told = [];
});

test("in the message box from the first key until a moment after the last", () => {
  key("#message", "keydown");
  jest.advanceTimersByTime(BOX_MS - LOOK_MS);
  key("#message");
  jest.advanceTimersByTime(BOX_MS - LOOK_MS);
  expect(told).toEqual([true]);
  jest.advanceTimersByTime(LOOK_MS);
  expect(told).toEqual([true, false]);
});

test("in any other field (a search, a name, a secret) longer: what is in it goes with the document", () => {
  for (const field of ["#name", "#find", "#secret", "#rich", "#terminal", "#text"]) {
    told = [];
    key(field);
    jest.advanceTimersByTime(FIELD_MS - LOOK_MS);
    expect([field, told]).toEqual([field, [true]]);
    jest.advanceTimersByTime(LOOK_MS);
    expect([field, told]).toEqual([field, [true, false]]);
  }
});

test("a longer text stands there with words in it: until it is closed or emptied, or some minutes after the last key, also when something else is typed meanwhile", () => {
  const text = () => $("#text") as HTMLTextAreaElement;
  const write = () => { told = []; text().value = "Look after the garden"; key("#text"); key("#find"); jest.advanceTimersByTime(TEXT_MS / 2); expect(told).toEqual([true]); };
  write();
  text().value = "";
  jest.advanceTimersByTime(LOOK_MS);
  expect(told).toEqual([true, false]);
  write();
  jest.advanceTimersByTime(TEXT_MS / 2);
  expect(told).toEqual([true, false]);
  write();
  text().remove();
  jest.advanceTimersByTime(LOOK_MS);
  expect(told).toEqual([true, false]);
});

test("a key anywhere else is no typing", () => {
  for (const at of ["#tick", "#go"]) key(at, "keydown");
  expect(told).toEqual([]);
});

test("somebody who writes on without a pause doesn't hold the window for ever: their words go over while they type; a pause, and it counts anew", () => {
  for (let ms = 0; ms < BOX_LONGEST_MS + 1_000; ms += 100) { key("#message"); jest.advanceTimersByTime(100); }
  expect(told).toEqual([true, false]);
  jest.advanceTimersByTime(BOX_MS);
  key("#message");
  expect(told).toEqual([true, false, true]);
});

test("a letter being put together has as long as it needs", () => {
  key("#message", "compositionstart");
  jest.advanceTimersByTime(BOX_LONGEST_MS * 3);
  expect(told).toEqual([true]);
  key("#message", "compositionend");
  jest.advanceTimersByTime(BOX_MS);
  expect(told).toEqual([true, false]);
});

test("a field that goes with what was typed, a name that was changed, is waited for no longer", () => {
  key("#name");
  $("#name").remove();
  jest.advanceTimersByTime(LOOK_MS);
  expect(told).toEqual([true, false]);
});
