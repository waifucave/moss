// `browser.point`: the engine reads what the person points at, in one call for each press, with a script of its own.
import { describe, expect, test } from "bun:test";
import { MOSS_ERR } from "@waifucave/moss-protocol";
import { PagePoints } from "../../src/browser/point-page";
import { browserRpcHandlers } from "../../src/browser/rpc-handlers";
import type { MossConn } from "../../src/ipc/moss";

const READING = { title: "Prices", url: "https://example.com/", width: 800, height: 600, parts: [{ x: 1, y: 2, width: 3, height: 4, kind: "button", name: "Sign up" }] };
const SAID = { words: "Sign up", place: "form > button" };

function page() {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const at = { loader: "L1", worlds: 0, fails: false, gone: false };
  const cdp = async (_tab: string, method: string, params?: Record<string, unknown>): Promise<unknown> => {
    calls.push([method, params]);
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F", loaderId: at.loader } } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: ++at.worlds };
    if (at.fails) return { exceptionDetails: { text: "no" } };
    return { result: { value: String(params!["expression"]).includes("})(null, ") ? READING : at.gone ? { words: "", place: "", gone: true } : SAID } };
  };
  return { cdp, calls, at };
}

describe("what the person points at", () => {
  test("the parts are read in a world of their own in the page, and the chosen part's words in that same one", async () => {
    const p = page(), points = new PagePoints();
    expect(await points.point(p.cdp, "t", undefined)).toEqual(READING);
    expect(await points.point(p.cdp, "t", 0)).toEqual(SAID);
    expect(await points.point(p.cdp, "t", { x: 0, y: 0, width: 10, height: 10 })).toEqual(SAID);
    expect(p.at.worlds).toBe(1);
    expect(p.calls.filter(([m]) => m === "Runtime.evaluate").map(([, q]) => q!["contextId"])).toEqual([1, 1, 1]);
  });

  test("a page that changed meanwhile, one never read and one that can't be read are said", async () => {
    const p = page(), points = new PagePoints();
    await expect(points.point(p.cdp, "t", 0)).rejects.toThrow("The page has changed.");
    await points.point(p.cdp, "t", undefined);
    // The page drew itself anew without the part that was chosen.
    p.at.gone = true;
    await expect(points.point(p.cdp, "t", 0)).rejects.toThrow("The page has changed.");
    p.at.gone = false;
    p.at.loader = "L2";
    await expect(points.point(p.cdp, "t", 0)).rejects.toThrow("The page has changed.");
    p.at.fails = true;
    await expect(points.point(p.cdp, "t", undefined)).rejects.toThrow("The page can't be read.");
  });

  test("it is the panel's call: a plugin that doesn't hold the browser is refused, and so are words that aren't a part or an area", async () => {
    const p = page(), service = { cdp: (_c: unknown, tab: string, method: string, params?: Record<string, unknown>) => p.cdp(tab, method, params) };
    const answers = browserRpcHandlers(() => service as never, (id) => id === "moss/browser-view")["browser.point"]!, point = async (c: MossConn, q: unknown) => answers(c, q);
    const conn = (pluginId: string) => ({ role: "layer", caller: { kind: "plugin", pluginId } }) as unknown as MossConn;
    expect(await point(conn("moss/browser-view"), { id: "t" })).toEqual(READING);
    await expect(point(conn("moss/other"), { id: "t" })).rejects.toMatchObject({ code: MOSS_ERR.ROLE_REFUSED });
    const before = p.calls.length;
    for (const of of ["alert(1)", -1, { x: 0, y: 0, width: 1, height: 1, script: "alert(1)" }]) await expect(point(conn("moss/browser-view"), { id: "t", of })).rejects.toThrow("parameters aren't what it takes");
    expect(p.calls.length).toBe(before);
  });
});
