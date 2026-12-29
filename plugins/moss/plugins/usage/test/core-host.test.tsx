// The usage entries on the app's own route: no host given, the moss tree's core client (`usage.*` over the layer's
// connection) feeds them. The layer bundle binds `moss/usage` (apps/desktop/src/layer/moss), or neither draws.
import { fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { coreUsageApi } from "../src/ui/host";
import { UsageSection, UsageTabEntry } from "../client/entries";
import { setLanguage } from "../src/strings";

afterEach(cleanup);

const handlers = () => ({
  "usage.summary": ((p: { groupBy: string }) => ({ groups: [{ key: p.groupBy === "source" ? "moss" : "2026-11-13", inputTokens: 900, outputTokens: 300 }] })) as never,
  "usage.plans": (() => ({ readings: [] })) as never,
  "usage.rows": (() => ({ rows: [] })) as never,
});

describe("the usage entries over the core's usage methods", () => {
  test("coreUsageApi maps rows, plans and summary onto usage.rows, usage.plans and usage.summary", async () => {
    const core = fakeCore(handlers() as never);
    const api = coreUsageApi(core);
    expect(await api.plans()).toEqual({ readings: [] });
    expect(await api.summary({ from: 1, to: 2, groupBy: "source" })).toEqual([{ key: "moss", inputTokens: 900, outputTokens: 300 }]);
    expect(await api.rows({ since: 1 })).toEqual({ rows: [] });
    expect(core.calls.map((c) => c.method)).toEqual(["usage.plans", "usage.summary", "usage.rows"]);
  });

  test("in a Japanese window the numbers are written as Japanese writes them", async () => {
    const core = fakeCore({ ...handlers(), "usage.summary": ((p: { groupBy: string }) => ({ groups: [{ key: p.groupBy === "day" ? "2026-11-13" : "moss", inputTokens: 34_000, outputTokens: 300 }] })) } as never);
    const runtime = runtimeWith({ core: () => core, api: () => { throw new Error("no api"); }, t: (_id, key) => key });
    try {
      setWindowStrings({ ...EMPTY_STRINGS, lang: "ja" });
      const { container } = render(<TestLayer runtime={runtime}><UsageSection props={{}} /></TestLayer>);
      await act(() => settle());
      expect(container.textContent).toContain("3.4万");
      expect(container.querySelector(".cl-usage__axis")!.textContent).toMatch(/月\d+日/);
    } finally { setWindowStrings(EMPTY_STRINGS); setLanguage(undefined); }
  });

  test("with no host given, the Settings section and the island tab draw the counted tokens from the core", async () => {
    const core = fakeCore(handlers() as never);
    const runtime = runtimeWith({ core: () => core, api: () => { throw new Error("no api"); }, t: (_id, key) => key });
    const { container } = render(<TestLayer runtime={runtime}><UsageTabEntry props={{ expanded: true }} /></TestLayer>);
    await act(() => settle());
    expect(container.textContent ?? "").toMatch(/1\.2k tokens/);
    cleanup();
    const section = render(<TestLayer runtime={runtime}><UsageSection props={{}} /></TestLayer>);
    await act(() => settle());
    expect(section.container.textContent ?? "").toMatch(/900 in · 300 out/);
    expect(core.calls.some((c) => c.method === "usage.summary")).toBe(true);
  });
});
