// The line under an editor's bar speaks the window's language (client/said.ts), in Office, Creative and Media.
import "./setup";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LocaleSchema } from "@waifucave/moss-plugin-sdk";
import { EMPTY_STRINGS, setWindowStrings } from "@waifucave/moss-plugin-sdk/ui";
import { keptNot } from "../client/kept";
import { inWords, saidParts } from "../client/said";
import en from "../client/said/en.json" with { type: "json" };
import ja from "../client/said/ja.json" with { type: "json" };
import { FALLBACK_NOTE, keptNote, refusalLine, TOO_BIG_NOTE, UNREADABLE_NOTE } from "../shared/save-guard";
import { DIFFERENT_DOCUMENT } from "../client/identity";
import { CreativeToolbar } from "../../creative/client/toolbar";
import { appById, FIG_COPY, JSON_READ_ONLY } from "../../creative/shared/apps";
import { exportExists, HELD_NOTE, lostText, madeText, restoreFailed } from "../../creative/shared/library";
import { keptWords, SVG_NOTE } from "../../creative/shared/save";
import { SAVE_GUARD_SENTENCE } from "../../media/shared/ecproj";
import { WHY_ABSOLUTE, WHY_DOTDOT } from "../../media/shared/fence";

const japanese = () => setWindowStrings({ lang: "ja", strings: {} } as never);
afterEach(() => { cleanup(); setWindowStrings(EMPTY_STRINGS); });

test("the two tables hold the same sentences with the same places in them", () => {
  const places = (s: string) => [...new Set(s.match(/\{\w+\}/g) ?? [])].sort();
  const a = LocaleSchema.parse(en).strings as Record<string, string>, b = LocaleSchema.parse(ja).strings as Record<string, string>;
  expect(Object.keys(b)).toEqual(Object.keys(a));
  for (const k of Object.keys(a)) expect([k, places(b[k]!)]).toEqual([k, places(a[k]!)]);
});

test("an English window has the line as it was written; a Japanese one has it in Japanese, with the reason in it", () => {
  const lines: [string, string][] = [
    ["Saving…", "保存しています…"],
    ["Saved to home/Mac/St. Mary. Plan.docx.", "home/Mac/St. Mary. Plan.docxに保存しました。"],
    ["Saved as Plan.docx.", "Plan.docxとして保存しました。"],
    [`Not saved: ${DIFFERENT_DOCUMENT}`, "保存していません。エディタが別の書類を表示しているため、何も書き込んでいません。"],
    ["Plan.pdf wasn't opened: Old.pdf has unsaved changes.", "Plan.pdfを開けませんでした。Old.pdfには未保存の変更があります。"],
    [`Opened Plan.docx. ${keptNote("charts, pivot tables (2)")} ${FALLBACK_NOTE}`, "Plan.docxを開きました。この書類には、エディタで保持できない内容（グラフ、ピボットテーブル (2)）があります。「別名で保存」を使ってください。エディタが何を保持したかを確認できなかったため、内容が失われる保存はここではできません。「別名で保存」を使ってください。"],
    ["Vector saves .svg files; choose a name ending in .svg", "Vectorで保存できるのは.svgです。末尾が.svgの名前にしてください。"],
    ["Opened Film.fcproj. 3 media file(s), all online.", "Film.fcprojを開きました。メディアファイル3個はすべて利用できます。"],
    ["Not saved: Plan.docx is open in another program on Studio (Microsoft Word), so it wasn't saved. Close it there and save again.", "保存していません。Studioの別のプログラム（Microsoft Word）が「Plan.docx」を開いているため、保存できませんでした。閉じてからもう一度保存してください。"],
    ["Not saved: Plan.docx is still being read by MOSS on Studio, so it wasn't saved. Save again in a moment.", "保存していません。StudioのMOSSが「Plan.docx」を読み取り中のため、保存できませんでした。しばらくしてからもう一度保存してください。"],
    ["Not renamed: there is already a Logo.svg here", "名前を変更できませんでした。ここにはすでにLogo.svgがあります。"],
    // An editor's or the system's own words for an error stay as they are.
    ["Not saved: ENOSPC: no space left on device", "保存していません。ENOSPC: no space left on device。"],
    ["something nobody wrote down", "something nobody wrote down"],
  ];
  for (const [text] of lines) expect(inWords(text)).toBe(text);
  japanese();
  for (const [text, words] of lines) expect(inWords(text)).toBe(words);
  expect(saidParts("pictures (3), macros, rare things")).toBe("画像 (3)、マクロ、rare things");
});

/** Answers nobody is shown, and pieces of the lines above them in `own`. */
const NOT_LINES = ["cancelled", "nothing was picked", "X. Choose where to save.", "Added X photoX"];

test("every line the panels write has its Japanese", () => {
  japanese();
  const own = ["Not renamed: there is already a Logo.svg here", "a.psd is already there. Choose where to save.", "Added 1 photo.", "Added 2 photos: x.txt isn't a photo format Photo library takes", UNREADABLE_NOTE, TOO_BIG_NOTE, FIG_COPY, JSON_READ_ONLY, SVG_NOTE, SAVE_GUARD_SENTENCE, WHY_DOTDOT, WHY_ABSOLUTE, exportExists("a.jpg"), madeText(["a.jpg"]), madeText(["a.jpg", "b.jpg"]), lostText(["a.jpg"]), lostText(["a.jpg", "b.zip"]),
    `${restoreFailed("why")} ${HELD_NOTE}`, keptNot("a.psd"), "a.mp4, b.mp4 came from your own files and can't be read any more: pick it again with Import…", keptWords("a.png"), keptWords("a.png", "a.psd"), ...(["unchecked", "changed", "removed", "gone", undefined] as const).map((how) => refusalLine({ kinds: "charts", ...(how !== undefined ? { how } : {}) }))];
  const written: string[] = [];
  for (const file of ["office/client/controller.ts", "office/client/index.tsx", "creative/client/controller.ts", "creative/client/index.tsx", "creative/client/library.ts", "media/client/controller.ts", "media/client/index.tsx"]) {
    const code = readFileSync(join(import.meta.dir, "..", "..", file), "utf8");
    // What is written out in place; a name in it stands as one.
    for (const m of code.matchAll(/(?:\btext: |\bbusy: |\bno\(|: )(?:"([^"\n]+)"|`((?:[^`$]|\$\{[^{}`]*\})+)`)/g)) {
      const at = code.slice(Math.max(0, m.index - 60), m.index + 6);
      if (!/(text: |busy: |no\()$/.test(m[0].slice(0, m[0].search(/["`]/))) && !/setSaid|note: /.test(at)) continue;
      const text = (m[1] ?? m[2]!).replace(/\$\{[^{}?]*\? "([^"]+)" : "[^"]*"\}/g, "$1").replace(/\$\{[^{}]*\}/g, "X");
      if (/[a-z]{3}/.test(text.replace(/X/g, ""))) written.push(text);
    }
  }
  expect(written.length).toBeGreaterThan(80);
  expect([...own, ...written].filter((text) => !/[ぁ-んァ-ン]/.test(inWords(text)) && !NOT_LINES.includes(text))).toEqual([]);
});

test("the strip draws its line in the window's language", () => {
  japanese();
  const nothing = async () => undefined;
  const { container } = render(<CreativeToolbar app={appById("figcraft")!} canvas={document.createElement("canvas")} appearance={{} as never}
    view={{ fetched: "ready", size: 1, editor: "ready", dirty: false, name: "A.figcraft", note: { text: "Saved to home/Mac/A.figcraft." } }}
    ctl={{ open: nothing, save: nothing, saveAs: nothing, rename: nothing, history: nothing }} />);
  expect(container.querySelector("[data-creative-note]")?.textContent).toBe("home/Mac/A.figcraftに保存しました。");
});
