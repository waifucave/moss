import { expect, test } from "bun:test";
import { bundledFailure } from "./bundled-failed";

const went = "[plugins] plugin MCP acc-fields/local: its plugin's worker went during the listing; listing again";

test("a worker that went during a listing and listed afterwards is not a failed listing", () => {
  expect(bundledFailure(`${went}\n[plugins] plugin MCP acc-fields/local: listed 1 tool(s): FieldsLocal`)).toBeUndefined();
});

test("a worker that went and never listed again fails", () => {
  expect(bundledFailure(`${went}\n[plugins] plugin MCP other/x: listed 1 tool(s): A`)).toBe(went);
});

test("a listing that couldn't be made fails whatever follows", () => {
  const bad = "[plugins] plugin MCP moss/web/web: its tools couldn't be listed (x)";
  expect(bundledFailure(`${bad}\n[plugins] plugin MCP moss/web/web: listed 2 tool(s): WebSearch, WebFetch`)).toBe(bad);
});

test("a plugin a row crashes on purpose is not read", () => {
  expect(bundledFailure("[plugins] plugin MCP a/b: its plugin's worker went (acceptance crash: on purpose)")).toBeUndefined();
});

test("a server that lists again only after the judged turn still fails", () => {
  const before = `${went}\n`;
  const log = `${before}[plugins] plugin MCP acc-fields/local: listed 1 tool(s): FieldsLocal`;
  expect(bundledFailure(log, before.length)).toBe(went);
  expect(bundledFailure(log, log.length)).toBeUndefined();
});

const wentJuniper = "[plugins] plugin MCP acc-juniper/stage: its plugin's worker went during the listing; listing again";

test("a worker that went for a plugin removed or switched off before the judged turn is forgiven", () => {
  const before = `${wentJuniper}\n`;
  const log = `${before}[plugins] plugin MCP other/x: listed 1 tool(s): A\n`;
  expect(bundledFailure(log, log.length, [{ id: "acc-juniper", at: before.length - 5 }])).toBeUndefined();
  expect(bundledFailure(log, log.length, [{ id: "acc-juniper", at: before.length + 3 }])).toBeUndefined();
  expect(bundledFailure(log, undefined, [{ id: "acc-juniper", at: 0 }])).toBeUndefined();
});

test("a worker that went for a plugin ended only after the judged turn still fails", () => {
  const log = `${wentJuniper}\n[plugins] plugin MCP other/x: listed 1 tool(s): A\n`;
  const turnAt = wentJuniper.length + 1;
  expect(bundledFailure(log, turnAt, [{ id: "acc-juniper", at: log.length }])).toBe(wentJuniper);
});

test("a worker that went for a plugin never removed or switched off, and never listed again, still fails", () => {
  expect(bundledFailure(`${wentJuniper}\n`, undefined, [])).toBe(wentJuniper);
  expect(bundledFailure(`${wentJuniper}\n`, undefined, [{ id: "acc-other", at: 0 }])).toBe(wentJuniper);
  expect(bundledFailure(`${wentJuniper}\n`)).toBe(wentJuniper);
});

test("a plugin id that only starts like the removed one is not the removed plugin", () => {
  expect(bundledFailure(`${wentJuniper}\n`, undefined, [{ id: "acc-jun", at: 0 }])).toBe(wentJuniper);
});

test("a listing that couldn't be made fails even for a removed plugin", () => {
  const bad = "[plugins] plugin MCP acc-juniper/stage: its tools couldn't be listed (x)";
  expect(bundledFailure(bad, undefined, [{ id: "acc-juniper", at: 0 }])).toBe(bad);
});

test("a worker that went after the judged turn and listed again afterwards, both after it, is not a failure", () => {
  const turn = "[plugins] plugin MCP moss/web/web: listed 2 tool(s): WebSearch, WebFetch\n";
  const log = `${turn}${went}\n[plugins] plugin MCP acc-fields/local: listed 1 tool(s): FieldsLocal\n`;
  expect(bundledFailure(log, turn.length)).toBeUndefined();
});

test("a worker that went after the judged turn and never listed again anywhere still fails", () => {
  const turn = "[plugins] plugin MCP moss/web/web: listed 2 tool(s): WebSearch, WebFetch\n";
  const log = `${turn}${went}\n[plugins] plugin MCP other/x: listed 1 tool(s): A\n`;
  expect(bundledFailure(log, turn.length)).toBe(went);
});

test("a server's own program that ended is read as a worker that went is", () => {
  const ended = "[plugins] plugin MCP moss/opensky/opensky: its program ended during the listing; listing again";
  expect(bundledFailure(`${ended}\n`)).toBe(ended);
  expect(bundledFailure(`${ended}\n[plugins] plugin MCP moss/opensky/opensky: listed 2 tool(s): js, js_reset\n`)).toBeUndefined();
});
