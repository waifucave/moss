import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { toolSentence, toolFragment } from "../client/tool-phrases";
import { S } from "../client/strings";
import ja from "../locales/ja.json" with { type: "json" };

afterEach(() => setWindowStrings(EMPTY_STRINGS));

test("the tool's title, the count and an interrupted step follow the window language without exposing an alias", () => {
  const tool = { callId: "a", name: "mcp__whiteboard-__WhiteboardEdit_be4447", displayTitle: "Edit whiteboard", status: "succeeded" as const };
  expect(toolSentence([tool])).toBe("Edited the whiteboard");
  setWindowStrings(ja);
  expect(toolSentence([tool, { ...tool, callId: "b" }])).toBe("Whiteboardを編集しました × 2");
  expect(toolSentence([{ ...tool, status: "running" }])).toBe("Whiteboardを編集中");
  expect(toolSentence([{ ...tool, status: "interrupted" }])).toBe("Whiteboard · Edit whiteboard（1件停止）");
  expect(toolFragment("mcp__papers__find_notes", 1)).toContain("Papersのfind notes");
});

test("an existing run follows the language without changing tool names or agent messages", () => {
  const calls = ["a", "b"].map(callId => ({ callId, name: "Bash", status: "succeeded" as const }));
  expect(toolSentence(calls)).toBe("Ran 2 commands");
  setWindowStrings(ja);
  expect(toolSentence(calls)).toBe("コマンドを2件実行");
  expect(toolFragment("does:Sessions:archive", 12)).toBe("セッションを12件アーカイブ");
  expect(toolFragment("Read", 1100, "doing")).toBe("ファイルを1,100件読み込み中");
  expect(toolSentence([{ ...calls[0]!, about: "List the files" }])).toBe("List the files");
  expect(calls.map(c => c.name)).toEqual(["Bash", "Bash"]);
  expect(S.proposalKnows).toBe("この会話を引き継ぎます");
  expect(S.proposalFresh).toBe("依頼内容だけを伝えます");
  setWindowStrings(EMPTY_STRINGS);
  expect(toolSentence(calls)).toBe("Ran 2 commands");
});
