import { expect, test } from "bun:test";
import { personLine } from "../messages/lines";
import { momentOf } from "../messages/tools";

test("the bot reads a message, reply and search day in the person’s zone", () => {
  const sentAt = Date.UTC(2026, 11, 29, 23, 30);
  const line = personLine({ id: "m1", from: "user", text: "Tomorrow", device: "phone", clientMessageId: "c1", sentAt,
    replyTo: { message: "m0", thread: "thread", by: "bot", text: "Hello", at: sentAt - 60000 } }, "Asia/Tokyo");
  expect(line).toContain("30 Dec 2026, 08:30, Asia/Tokyo");
  expect(line).toContain("30 Dec 2026, 08:29");
  expect(momentOf("2026-12-30", false, "Asia/Tokyo")).toBe(Date.UTC(2026, 11, 29, 15));
  expect(momentOf("2026-12-30T08:30", false, "Asia/Tokyo")).toBe(sentAt);
  expect(momentOf("2026-12-29T23:30Z", false, "Asia/Tokyo")).toBe(sentAt);
});
