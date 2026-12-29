// The files a bot's reply showed: where each lies, and that a press gets one from another environment. The bridge is a stand-in.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";
import type { Attachment, OpenedReplyFile } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { BotReplyFiles } = await import("../src/window/conversation/BotReplyFiles");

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

/** The files of one message as they are drawn: each photo of the row by its name and its words, and the files that stand by themselves. */
const picture = (n: number, more: Partial<Attachment> = {}): Attachment => ({ name: `Frame ${n}.jpg`, kind: "image", n, seq: 9, state: "ok", preview: `data:image/jpeg;base64,${n}`, ...more });
const drawn = async (files: Attachment[], bridge: Record<string, unknown> = {}) => {
  (window as unknown as { moss: unknown }).moss = bridge;
  const r = render(h(BotReplyFiles, { files, bot: "maple", seq: 9 }));
  await settled();
  const all = (of: string) => [...r.container.querySelectorAll<HTMLElement>(of)];
  return { r, row: () => all(".basic-photos__track > button"), words: () => all(".basic-photos__words"), alone: () => all(".reply-files__row > button") };
};

test("a remote picture offers a download on its own and in a row", async () => {
  for (const files of [[picture(1)], [picture(1), picture(2)]]) {
    const opened: number[] = [];
    const { r } = await drawn(files, {
      openReplyFile: async (_b: string, _s: number, n: number, action: string) => {
        if (action === "open") opened.push(n);
        return { ok: true, exists: true, ...(n === 1 && action === "stat" ? { on: "Studio" } : {}) };
      },
    });
    const signs = r.container.querySelectorAll(".reply-files__download");
    expect(signs).toHaveLength(1);
    await act(async () => { fireEvent.click(signs[0]!); });
    expect(opened).toEqual([1]);
    expect(r.container.querySelector(".reply-files__download")).toBeNull();
    r.unmount();
  }
});

test("one picture stands as it did; two or more are a row, each with its place in it, and none has an empty line for words", async () => {
  for (const many of [1, 2, 5, 11]) {
    const { r, row, words, alone } = await drawn(Array.from({ length: many }, (_, i) => picture(i + 1)));
    expect(row().map((b) => b.getAttribute("aria-label"))).toEqual(many === 1 ? [] : Array.from({ length: many }, (_, i) => `Open Frame ${i + 1}.jpg, ${i + 1} of ${many}`));
    expect([alone().length, words().length, r.container.querySelectorAll("img").length]).toEqual([many === 1 ? 1 : 0, 0, many]);
    r.unmount();
  }
});

test("a picture's title and caption stand under it, where it has them", async () => {
  const { r, row, words } = await drawn([picture(1), picture(2, { title: "The turn" }), picture(3, { caption: "Just before the end" }), picture(4, { title: "The end", caption: "Everybody laughs" })]);
  expect(row().map((b) => b.textContent)).toEqual(["", "The turn", "Just before the end", "The endEverybody laughs"]);
  expect(words().length).toBe(3);
  expect(row().at(-1)!.getAttribute("aria-label")).toBe("Open The end, 4 of 4, Everybody laughs");
  r.unmount();
});

test("the other files of the message stand by themselves, in their order", async () => {
  const { r, row, alone } = await drawn([{ name: "Plan.pdf", kind: "file", n: 1, seq: 9, state: "ok" }, picture(2), { name: "Sheet.xlsx", kind: "file", n: 3, seq: 9, state: "ok" }, picture(4)]);
  expect(row().map((b) => b.getAttribute("aria-label"))).toEqual(["Open Frame 2.jpg, 1 of 2", "Open Frame 4.jpg, 2 of 2"]);
  expect(alone().map((b) => [b.title, b.dataset.file])).toEqual([["Plan.pdf", "f1"], ["Sheet.xlsx", "f3"]]);
  r.unmount();
});

test("a picture without a small one keeps its place: the library's comes into it, and one that is gone says so", async () => {
  let come = (_: { picture?: string }): void => {};
  const { r, row } = await drawn([picture(1), picture(2, { preview: undefined, kept: "file_2" }), picture(3, { preview: undefined }), picture(4)], {
    libraryPreview: (id: string) => new Promise((ok) => { expect(id).toBe("k.file_2"); come = ok; }),
    openReplyFile: async (_b: string, _s: number, n: number): Promise<OpenedReplyFile> => ({ ok: true, exists: n !== 4 }),
  });
  expect(row().map((b) => b.textContent)).toEqual(["", "", "Photo unavailable", "not found"]);
  expect(row().map((b) => (b as HTMLButtonElement).disabled)).toEqual([false, false, false, true]);
  await act(async () => { come({ picture: "data:late" }); });
  expect(row()[1]!.querySelector("img")?.getAttribute("src")).toBe("data:late");
  expect(row()[3]!.querySelector("img")).not.toBeNull();
  r.unmount();
});

test("a press opens the picture that was pressed, by its own event where the message has several", async () => {
  const asked: string[] = [];
  const { r, row } = await drawn([picture(1), picture(1, { seq: 10 })], { openReplyFile: async (_b: string, seq: number, n: number, action: string): Promise<OpenedReplyFile> => { asked.push(`${action} ${seq}/${n}`); return { ok: true, exists: true }; } });
  await act(async () => { fireEvent.click(row()[1]!); });
  expect(asked).toEqual(["stat 9/1", "stat 10/1", "open 10/1"]);
  r.unmount();
});
