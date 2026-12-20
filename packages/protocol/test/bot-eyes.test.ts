import { expect, test } from "bun:test";
import { BotFace, BotFaceInput, MakeBotInput } from "../src/bots";

test("capsules are valid on stored faces, edits and MakeBot", () => {
  const face = { eyes: "capsule" };
  expect(BotFace.parse(face)).toEqual(face);
  expect(BotFaceInput.parse(face)).toEqual(face);
  expect(MakeBotInput.parse({ name: "Scout", face }).face).toEqual(face);
  expect(BotFaceInput.safeParse({ eyes: "unknown" }).success).toBe(false);
});
