// Which pictures stand together in one row (window/conversation/photoRows.ts).
import { expect, test } from "bun:test";
import type { Attachment, Message } from "../src/shared/view";
import { blockRow, photoBlocks, withPhotoRows, type InRows } from "../src/window/conversation/photoRows";

const picture = (seq: number, n: number): Attachment => ({ name: `${seq}-${n}.jpg`, kind: "image", n, seq, state: "ok" });
const pdf = (seq: number, n: number): Attachment => ({ name: `${seq}-${n}.pdf`, kind: "file", n, seq, state: "ok" });
const said = (seq: number, text: string, files?: Attachment[]): InRows => ({ id: `s#${seq}`, seq, from: "bot", text, at: seq, message: "m1-aaaaa", ...(files === undefined ? {} : { files }) });
const block = (...items: object[]): string => ["```moss-bot", JSON.stringify({ type: "photos", items }), "```"].join("\n");
const names = (m: Message): string[] => (m.files ?? []).map((f) => [f.name, f.title, f.caption].filter(Boolean).join(" "));

test("the pictures of a message with more files than one event holds stand in the first one; its other files stay where they came", () => {
  const all = [said(1, "Here they are."), said(2, "", [picture(2, 1), pdf(2, 2), picture(2, 3)]), said(3, "", [picture(3, 1), pdf(3, 2)]), said(4, "", [picture(4, 1)])];
  const got = withPhotoRows(all);
  expect(got.map(names)).toEqual([[], ["2-1.jpg", "2-3.jpg", "3-1.jpg", "4-1.jpg", "2-2.pdf"], ["3-2.pdf"]]);
  // The same objects again while nothing changed, and the same row when it is read twice.
  expect(withPhotoRows(all).every((m, i) => m === got[i])).toBe(true);
  expect(withPhotoRows([...got, all[3]!]).map(names)).toEqual(got.map(names));
});

test("two messages have a row each, and a conversation from before messages had ids stays as it is", () => {
  const one = said(1, "", [picture(1, 1)]), other = { ...said(2, "", [picture(2, 1)]), message: "m2-bbbbb" };
  expect(withPhotoRows([one, other])).toEqual([one, other]);
  const { message: _m, ...old } = said(3, "", [picture(3, 1), picture(3, 2)]);
  expect(withPhotoRows([old, old])).toEqual([old, old]);
});

test("a photos block about the files sent with it gives them its titles, by their number among the pictures, and draws nothing itself", () => {
  const words = said(1, `Look.\n\n${block({ file: 2, title: "Beach", caption: "At dusk" })}`);
  const [text, files] = withPhotoRows([words, said(2, "", [pdf(2, 1), picture(2, 2), picture(2, 3)])]);
  expect(text!.below).toBe(true);
  expect(names(files!)).toEqual(["2-2.jpg", "2-3.jpg Beach At dusk", "2-1.pdf"]);
});

test("a block with its own pictures is one row: the named ones first, then the message's others; one that isn't there keeps its place", () => {
  const files = [picture(1, 1), picture(1, 2), pdf(1, 3), picture(1, 4)];
  const blocks = photoBlocks(`${block({ file: 2, title: "Hill" }, { file: 9 })}\n\nAnd\n\n${block({ file: 1 })}`);
  expect(blockRow(blocks, 0, files).map((f) => [f.name, f.title, f.state])).toEqual([["1-2.jpg", "Hill", "ok"], ["", undefined, "missing"]]);
  expect(blockRow(blocks, 1, files).map((f) => f.name)).toEqual(["1-1.jpg", "1-4.jpg"]);
});
