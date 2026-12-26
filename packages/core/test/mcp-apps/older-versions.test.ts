// The two fields of a bot's page (`page` on a stored message, `pages` on a call between environments) read by a MOSS that doesn't know them: the message's
// words stand, the call goes through, and a record written back has lost nothing. The older reader is today's schema without the field.
import { expect, test } from "bun:test";
import { AssistantMessageEvent, SessionEvent } from "@waifucave/moss-protocol";
import { WindowWords } from "../../src/mcp-apps/window-words";
import { messageOf } from "../../src/bots/messages/ledger";
import { KeptAct } from "../../src/sessions/kept-there";
import { projectRecords } from "../../src/sessions/wire";

const page = { callId: "toolu_1", from: "acme-charts" };
const stored = { type: "driver", seq: 4, at: 1, event: { type: "assistant_message", threadId: "main", text: "The chart", sent: true, page } };

test("an older reader takes a message with a page for its words", () => {
  const older = AssistantMessageEvent.omit({ page: true });
  expect(older.parse({ ...stored.event, seq: 4, sessionId: "b_luna", ts: 1 })).toMatchObject({ text: "The chart" });
});

test("a page of which a newer MOSS says more doesn't cost its message here", () => {
  const event = { ...stored.event, page: { ...page, size: "wide" }, seq: 4, sessionId: "b_luna", ts: 1 };
  expect(SessionEvent.parse(event)).toMatchObject({ text: "The chart", page });
});

test("a stored message keeps what its reader doesn't know: the record is passed on as it was written", () => {
  const unknown = { ...stored, event: { ...stored.event, later: { of: "a newer MOSS" } } } as never;
  const [e] = projectRecords([unknown], { kind: "bot", sealed: true } as never) as unknown as Record<string, unknown>[];
  expect([e!.text, e!.page, e!.later]).toEqual(["The chart", page, { of: "a newer MOSS" }]);
  expect(messageOf(unknown)?.text).toBe("The chart");
});

test("an older environment takes a call that says where it came from, and reads past it", () => {
  const call = { method: "session.send", params: { id: "b_luna", message: { text: "hi", clientMessageId: "m" } }, pages: true };
  expect(KeptAct.omit({ pages: true }).parse(call)).toEqual({ method: call.method, params: call.params });
  expect(KeptAct.parse(call).pages).toBe(true);
});

test("a phone's message isn't passed on as one from MOSS Code's window, which is all an older environment knows", () => {
  const words = new WindowWords();
  words.heard("phone", "pages");
  words.heard("code");
  expect([words.carried("phone"), words.carried("code"), words.carried("cli")]).toEqual([{ pages: true }, { window: true }, {}]);
  expect([words.has("phone"), words.has("code"), words.has("cli")]).toEqual([true, true, false]);
});
