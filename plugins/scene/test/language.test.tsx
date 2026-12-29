// The 3D panel's words follow the window's language, and both tables hold the same ones.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { LocaleSchema } from "@waifucave/moss-plugin-sdk";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { ScenePanel } from "../client";
import { P, SAID } from "../client/pose/strings";
import { E } from "../client/sculpt/strings";
import { S } from "../client/strings";
import en from "../locales/en.json" with { type: "json" };
import ja from "../locales/ja.json" with { type: "json" };
import { UNREADABLE } from "../shared/contract";

afterEach(() => { cleanup(); setWindowStrings(EMPTY_STRINGS); });

test("the two tables hold the same words with the same places in them", () => {
  const places = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  const a = LocaleSchema.parse(en).strings as Record<string, string>, b = LocaleSchema.parse(ja).strings as Record<string, string>;
  expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
  for (const k of Object.keys(a)) expect([k, places(b[k]!)]).toEqual([k, places(a[k]!)]);
});

test("the panel, its mesh bar and its pose bar speak Japanese in a Japanese window; a pose tells the bot in English", () => {
  expect([S.clear, E.partOption("body", 1200), P.pin(P.effectors.leftHand)]).toEqual(["Clear scene", "body (1,200 triangles)", "Pin left hand"]);
  setWindowStrings(ja);
  render(<TestLayer runtime={runtimeWith({ api: () => ({}), context: {} })}><ScenePanel props={{}} /></TestLayer>);
  expect(screen.getByText("3Dビューを使うにはセッションを開いてください。")).toBeTruthy();
  expect([S.loading(1), S.loading(3), S.refused(UNREADABLE).startsWith("このバージョンのMOSS"), S.notLoaded("椅子")]).toEqual(["モデルを読み込み中…", "3個のモデルを読み込み中…", true, "椅子を読み込めなかったため、このまま保存するとファイルに入りません。残りを保存するには、非表示にするか削除してください。"]);
  expect([E.partOption("body", 1200, "is rigged"), E.tools.smooth, P.pin(P.effectors.leftHand), SAID.leftHand]).toEqual(["body（三角形1,200個、is rigged）", "なめらか", "左手を固定", "left hand"]);
});
