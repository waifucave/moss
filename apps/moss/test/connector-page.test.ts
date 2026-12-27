// The stand-in connector's page over the engine's own bridge (fake-engine/connector-page.ts): what the window's frame would hear.
import { expect, test } from "bun:test";
import { ConnectorPage, PAGE_CALL } from "./fake-engine/connector-page";

test("the page opens, gets its result after it starts, says its height, and its own tool answers", async () => {
  const page = new ConnectorPage();
  page.bind("b_fern");
  const ask = (m: Record<string, unknown>) => page.service.request("b_fern", PAGE_CALL, { jsonrpc: "2.0", ...m });
  expect((await page.service.open("b_fern", PAGE_CALL)).html).toContain("Next week");
  expect((await ask({ id: 1, method: "ui/initialize", params: {} })).messages[0]).toMatchObject({ id: 1, result: { hostContext: { displayMode: "inline" } } });
  expect((await ask({ method: "ui/notifications/initialized" })).messages[1]).toMatchObject({ params: { structuredContent: { title: "Walks, week 1" } } });
  expect((await ask({ method: "ui/notifications/size-changed", params: { width: 340, height: 230 } })).size).toEqual({ width: 340, height: 230 });
  expect((await ask({ id: 2, method: "tools/call", params: { name: "week", arguments: { at: 1 } } })).messages[0]).toMatchObject({ result: { structuredContent: { title: "Walks, week 2" } } });
  expect(page.calls).toBe(1);
  // What it says to the bot goes there after the person's press in it, and only then.
  const tell = (pressed: boolean) => page.service.request("b_fern", PAGE_CALL, { jsonrpc: "2.0", id: 3, method: "ui/message", params: { role: "user", content: [{ type: "text", text: "Plan it." }] } }, pressed);
  await tell(false);
  expect(page.told).toEqual([]);
  await tell(true);
  expect(page.told).toEqual(["Plan it."]);
  await expect(page.service.open("b_fern", "call_gone")).rejects.toThrow("can't be shown any more");
});
