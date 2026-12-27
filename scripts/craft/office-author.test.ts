import { expect, test } from "bun:test";
import { storedZip } from "../acceptance/office-step";
import { hasCommentAuthor } from "./office-author";

test("the saved comment names the writer, independently of names in the document or comment text", () => {
  const doc = storedZip({ "word/comments.xml": '<w:comment w:author="MOSS"><w:t>Check alpha</w:t></w:comment>' });
  expect(hasCommentAuthor(doc, "MOSS", "Check alpha")).toBe(true);
  expect(hasCommentAuthor(doc, "alpha", "Check alpha")).toBe(false);
  const sheet = storedZip({
    "xl/threadedComments/threadedComment1.xml": "<text>Check B2</text>",
    "xl/persons/person.xml": '<person displayName="MOSS"/>',
  });
  expect(hasCommentAuthor(sheet, "MOSS", "Check B2")).toBe(true);
  expect(hasCommentAuthor(sheet, "alpha", "Check B2")).toBe(false);
  expect(hasCommentAuthor(sheet, "MOSS", "Another comment")).toBe(false);
  const note = storedZip({ "xl/comments1.xml": "<author>MOSS</author><t>Check B2</t>" });
  expect(hasCommentAuthor(note, "MOSS", "Check B2")).toBe(true);
});
