// The files a bot's reply showed: where each lies, and that a press gets one from another environment. The bridge is a stand-in.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { OpenedReplyFile } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { BotReplyFiles } = await import("../src/window/conversation/Conversation");

/** What was asked is answered, and drawn. */
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

test("a file on another environment is got at a press; one that is off or deleted says so", async () => {
  const asked: string[] = [];
  const says: Record<number, OpenedReplyFile> = { 1: { ok: true, exists: true, on: "Studio" }, 2: { ok: true, on: "Laptop", state: "away", why: "It is off." }, 3: { ok: true, state: "deleted", why: "Deleted." }, 4: { ok: true, exists: true } };
  (window as unknown as { moss: unknown }).moss = { openReplyFile: async (_bot: string, _seq: number, n: number, action: string): Promise<OpenedReplyFile> => { asked.push(`${action} ${n}`); return action === "stat" ? says[n]! : { ...says[n]!, ok: says[n]!.why === undefined }; } };
  const files = ["plan.pdf", "soil.xlsx", "draft.md", "beds.svg"].map((name, i) => ({ name, kind: "file" as const, n: i + 1, seq: 9, state: "ok" }));
  const r = render(h(BotReplyFiles, { files, bot: "maple", seq: 9 }));
  const chips = () => [...r.container.querySelectorAll<HTMLButtonElement>(".reply-files__chip")];
  await settled();
  expect(chips()[2]!.disabled).toBe(true);
  expect(chips().map((c) => c.querySelector(".attachment__kind")!.textContent)).toEqual([expect.any(String), "on Laptop, which is off", "deleted from the library", expect.any(String)]);
  expect(chips().map((c) => c.querySelector(".reply-files__get") !== null)).toEqual([true, false, false, false]);
  expect([chips()[0]!.getAttribute("aria-label"), chips()[3]!.getAttribute("aria-label")]).toEqual(["Get plan.pdf from Studio and open it", "Open beds.svg"]);
  expect(asked.filter((a) => a.startsWith("open"))).toEqual([]);
  await act(async () => { fireEvent.click(chips()[0]!); });
  await act(async () => { fireEvent.click(chips()[1]!); });
  await settled();
  expect(r.container.querySelector("[role=status]")!.textContent).toBe("It is off.");
  expect([asked.filter((a) => a.startsWith("open")), chips()[1]!.disabled]).toEqual([["open 1", "open 2"], false]);
  r.unmount();
});
