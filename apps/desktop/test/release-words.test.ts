// What MOSS Code's start page says of its release: every notice has a title and a sentence in both languages, and its button where one helps.
import { expect, test } from "bun:test";
import { releaseTitle, releaseWords, type ReleaseNoticeView } from "../src/core/release-words";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS } from "../src/main/ui/core-strings";
import { PAGE_CALLS } from "../src/main/core-pages";

const needs = "1.4.0", incoming = needs;
const all: ReleaseNoticeView[] = [
  ...["checking", "downloading", "installing"].map((phase) => ({ kind: "updating", phase, needs })), { kind: "offline", needs }, { kind: "cannot", needs }, { kind: "cannot", needs, command: "R" },
  ...["download", "packages", "place", "room", "notes", "back", "engine", "engine-stuck"].map((way) => ({ kind: "cannot", needs, way, from: needs, folder: "/h", why: "EACCES" })),
  { kind: "waiting", incoming, turns: 0, agents: 0 }, { kind: "waiting", incoming, turns: 2, agents: 1 }, { kind: "switching", incoming }, { kind: "engine-down", incoming },
];
for (const lang of ["en", "ja"] as const) test(`every release notice has its title, sentence and button (${lang})`, () => {
  const t = (key: string, p?: Record<string, string | number>) => translate({ lang, strings: CORE_STRINGS[lang]! }, `moss.core.${key}`, p);
  for (const n of all) {
    const title = releaseTitle(n, t), { text, action } = releaseWords(n, t);
    for (const words of [title, text, action?.label ?? "-"]) expect([n, words.includes("moss.core."), words.includes("{")]).toEqual([n, false, false]);
    if (action !== undefined) expect(PAGE_CALLS).toContain(action.call);
  }
});

test("going back offers Install, a newer one waiting offers Switch now", () => {
  const t = (key: string) => key;
  const back = { kind: "cannot", way: "back", needs, from: needs };
  expect([releaseWords(back, t).action?.call, releaseTitle(back, t)]).toEqual(["release.install", "release.title-needed"]);
  expect(releaseWords({ kind: "waiting", incoming, turns: 0, agents: 0 }, t).action?.call).toBe("release.switchNow");
});

test("waiting shows both counts, including a single agent", () => {
  const t = (key: string, p?: Record<string, string | number>) => translate({ lang: "en", strings: CORE_STRINGS.en! }, `moss.core.${key}`, p);
  const { text } = releaseWords({ kind: "waiting", incoming, turns: 2, agents: 1 }, t);
  expect(text).toContain("Replies in progress (2) · Agents running (1)");
});
