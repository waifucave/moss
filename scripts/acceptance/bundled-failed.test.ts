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
