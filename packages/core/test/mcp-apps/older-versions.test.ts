// The two fields of a bot's page (`page` on a stored message, `pages` on a call between environments) read by a MOSS that doesn't know them: the message's
// words stand, the call goes through, and a record written back has lost nothing. The older reader is today's schema without the field.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssistantMessageEvent, SessionEvent } from "@waifucave/moss-protocol";
import type { SessionRecord } from "../../src/contracts/session-host";
import { FakeClock } from "../../src/contracts/fakes/clock";
import { FakeSessionDriver } from "../../src/contracts/fakes/session-host";
import { DurableSessionHost } from "../../src/sessions/durable-host";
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
  words.heard("phone", "phone");
  words.heard("code");
  expect([words.carried("phone"), words.carried("code"), words.carried("cli")]).toEqual([{ pages: true }, { window: true }, {}]);
  expect([words.has("phone"), words.has("code"), words.has("cli")]).toEqual([true, true, false]);
});

const homes: string[] = [];
afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); });

test("an environment that copies the conversation, starts again and hands it on gives back every field, the ones it doesn't know too", () => {
  const home = () => { const h = mkdtempSync(join(tmpdir(), "moss-older-")); homes.push(h); return h; };
  /** An environment that took the conversation from another one, as it stands after its next start. */
  const copy = (from: DurableSessionHost, records: SessionRecord[]) => {
    const at = home(), start = () => new DurableSessionHost({ home: at, clock: new FakeClock(), computer: "Attic", runsHere: () => false, mayStart: () => false });
    start().ingest(from.get("b_luna")!, records, { from: "studio", late: false });
    const h = start();
    h.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" }, new FakeSessionDriver());
    return h;
  };
  const writer = new DurableSessionHost({ home: home(), clock: new FakeClock(), computer: "Studio" });
  writer.open({ id: "b_luna", kind: "bot", bot: "luna", computer: "Studio" }, new FakeSessionDriver());
  const said = (seq: number): SessionRecord => ({ type: "driver", seq, sessionId: "b_luna", ts: 5, epoch: 0, event: { type: "assistant_message", threadId: "main", text: "The chart", sent: true, page: { ...page, size: "wide" }, later: { of: "a newer MOSS" } } }) as unknown as SessionRecord;
  const log = writer.history("b_luna"), records = [...log, said(log.length)];
  const event = (h: DurableSessionHost) => { const last = h.history("b_luna").at(-1)!; return last.type === "driver" ? last.event : undefined; };
  const again = copy(writer, records), third = copy(again, [...again.history("b_luna")]);
  for (const h of [again, third]) expect(event(h)).toEqual((said(0) as unknown as { event: Record<string, unknown> }).event as never);
});
