import { afterEach, expect, test } from "bun:test";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { project } from "../client/project";
import { saidOutput, toolSentence, toolFragment } from "../client/tool-phrases";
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

test("a picture call says what it does, that its price is being asked for, and its answer sentence by sentence", () => {
  const call = { callId: "a", name: "mcp__moss__GenerateImage", status: "succeeded" as const };
  const events = [{ type: "tool_call", seq: 1, callId: "a", name: call.name, argsJson: "{}" }, { type: "tool_pricing", callId: "a", on: true }];
  const pricing = (more: object[] = []) => { const i = project([...events, ...more] as never, {}).items[0]!; return i.kind === "tool" ? i.call.pricing : undefined; };
  expect([pricing(), pricing([{ type: "tool_pricing", callId: "a", on: false }]), pricing([{ type: "tool_result", seq: 2, callId: "a", output: "x" }])]).toEqual([true, undefined, undefined]);
  const drawn = "Drawn with GPT Image 2.6 Flare (OpenAI), about $0.03. No image model is chosen, so the cheapest ready one was used; another can be chosen in Settings.";
  expect([toolSentence([call]), S.toolPricing, saidOutput(call, drawn)]).toEqual(["Made a picture", "Asking what it costs", drawn]);
  setWindowStrings(ja);
  expect([toolSentence([call]), toolFragment(call.name, 2, "doing"), S.toolPricing]).toEqual(["画像を1回作成", "画像を2回作成中", "料金を確認中"]);
  expect(saidOutput(call, drawn)).toBe("GPT Image 2.6 Flare（OpenAI）で作成しました。約$0.03。画像モデルが選ばれていないため、使える中で一番安いモデルを使いました。設定で変更できます。");
  expect(saidOutput(call, "Drawn with GPT Image 2.6 Flare (OpenAI), from about $0.05.")).toBe("GPT Image 2.6 Flare（OpenAI）で作成しました。約$0.05から。");
  expect(saidOutput(call, "No image model is ready. OpenAI isn't ready: set it up in Settings.")).toBe("使える画像モデルがありません。OpenAIはまだ使えません：設定で準備してください。");
  expect(saidOutput(call, "A file was made but couldn't be put in the outputs folder: it couldn't be moved (ENOSPC). It is kept at /a/b.png, and is moved to the outputs folder once there is room. Don't make it again.")).toContain("/a/b.pngに保管してあり");
  // Why a maker made none: the reason in the window's language, what the maker itself wrote as it came.
  expect(saidOutput(call, "Google refused to draw this: No people. Try a landscape.")).toBe("Googleがこの画像の作成を断りました：No people. Try a landscape。");
  expect(saidOutput(call, "Google refused to draw this: it is against its rules.")).toBe("Googleの規約に反するため、この画像は作成を断られました。");
  expect(saidOutput(call, "GPT Image 2.6 Flare makes 1 to 10 pictures at a time.")).toBe("GPT Image 2.6 Flareが一度に作れる画像は1〜10枚です。");
  expect(saidOutput(call, "GPT Image 2.6 Flare takes at most 16 pictures.")).toBe("GPT Image 2.6 Flareに渡せる画像は16枚までです。");
  expect(saidOutput(call, "GPT Image 2.6 Flare takes png, webp, jpeg pictures.")).toBe("GPT Image 2.6 Flareに渡せる画像はpng, webp, jpegだけです。");
  expect(saidOutput(call, "OpenAI didn't finish the picture. It may still be billed, so it wasn't asked for again.")).toStartWith("OpenAIは画像を完成できませんでした。");
  expect(saidOutput(call, "To draw, add your OpenAI key in Settings first.")).toBe("画像を作るには、先に設定でOpenAIのキーを追加してください。");
  expect(saidOutput(call, "Google's own words. As they came.")).toBe("Google's own words. As they came.");
  expect(saidOutput({ name: "Bash" }, "No image model is ready.")).toBe("No image model is ready.");
});
