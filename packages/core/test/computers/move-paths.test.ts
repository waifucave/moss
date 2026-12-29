import { expect, test } from "bun:test";
import { packedOf, recordOf } from "../../src/agents/move-list";
import type { SessionRecord } from "../../src/contracts/session-host";

test("a drive letter belongs to the path, before the reason in a move list", () => {
  const text = [
    "Take along:", "- C:\\Bilder\\grün.png: texture", "- d:/assets/scene.blend", '- "E:\\My Files\\a.txt" - notes',
    "Can stay:", "- C:\\old.txt", "Note to myself:", "Open the scene.",
  ].join("\r\n");
  expect(packedOf(text)).toEqual({
    take: [{ path: "C:\\Bilder\\grün.png", why: "texture" }, { path: "d:/assets/scene.blend" }, { path: "E:\\My Files\\a.txt", why: "notes" }],
    leave: ["C:\\old.txt"], note: "Open the scene.",
  });
});

test("a move offers drive paths in running words and commands with either separator", () => {
  const said: SessionRecord[] = [
    { type: "input", seq: 0, sessionId: "s", ts: 0, disposition: "turn", input: { from: "user", device: "d", clientMessageId: "c", sentAt: 0, text: 'See "D:/My Files/über.txt" and C:/exports/data.txt, or C:\\old.txt.' } },
    { type: "driver", seq: 1, sessionId: "s", ts: 0, event: { type: "agent_tool_call", id: "c", title: "type", status: "pending", kind: "execute", rawInput: { command: "type 'E:/new files/one.txt'" } } },
  ];
  expect(recordOf(said)).toEqual([
    { path: "D:/My Files/über.txt", by: "words" }, { path: "C:/exports/data.txt", by: "words" },
    { path: "C:\\old.txt", by: "words" }, { path: "E:/new files/one.txt", by: "command" },
  ]);
});
