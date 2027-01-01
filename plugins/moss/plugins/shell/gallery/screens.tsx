// Whole-window screens, for the owner's approval: the default shell on the runtime (`<Spot name="app.root">`) in a
// pretend world (`world.tsx`), every spot filled by the entry the resolution rules pick, on a desktop wallpaper with the
// macOS window controls drawn in. The M1 screens at 1440 by 900 and 1024 by 700, three at the reference shots' own
// window size (1512 by 950), and the M2 screens (Settings' plugins, the plugin index, the bot editor, the archive, an
// agent's live tab, add-ons) at 1440 by 900. The gallery shoots each in light and dark.
//
// A code session has every panel: its column, the terminal, the changes, the files (its folder) and the browser (lane
// L's, so the host's placeholder for now). A bot's tab has its slim column and the browser; one of its coding agents
// opens in the panel as a live tab of its own (the owner's item 90).
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { Spot, useTabTitle, type FloatingNow, type ShardDesign } from "@waifucave/moss-plugin-sdk/ui";
import type { EntryComponent } from "../client/local";
import { startStill, type StartState } from "@waifucave/moss-plugin-sdk/start";
import "../../../../../packages/plugin-sdk/src/ui/start/start.css";
import { useEffect, useRef, useState } from "react";
import { writeNote } from "../../conversation/client/card-notes";
import type { ConversationItem, FileEdit, ToolCall } from "../../conversation/client/types";
import { CURRENT_MODELS } from "../../composer/gallery/current-models";
import { APPROVAL_PENDING, APPROVAL_PENDING_CARD, BROWSER_CARDS, CHROME_ADD, CHROME_ADD_CARD, CHROME_ASKS, CHROME_CARD, CHROME_CONNECT, CHROME_CONNECT_CARD, CHROME_IN_USE, CHROME_PERMISSIONS, CHROME_PERMISSIONS_CARD, CHROME_REFUSED, CHROME_REFUSED_CARD, LONG_CARD, QUESTION_SINGLE, THIRD_CARD, WAITING_CARD, approval, at, bot, openuiBlock, tool, user } from "../../conversation/gallery/fixtures";
import type { ShellStart } from "../client/Shell";
import creativeManifest from "../../../../creative/moss.json";
import mediaManifest from "../../../../media/moss.json";
import mochiManifest from "../../../../mochi-maker/moss.json";
import officeManifest from "../../../../office/moss.json";
import previewManifest from "../../../../preview/moss.json";
import sceneManifest from "../../../../scene/moss.json";
import vscodeManifest from "../../../../vscode/moss.json";
import screenViewManifest from "../../screen-view/moss.json";
import browserManifest from "../../browser-view/moss.json";
import { BrowserPanel } from "../../browser-view/client/BrowserPanel";
import "../../browser-view/client/styles.css";
import { NewSessionSample } from "../../canvas/gallery/new-session";
import { RoutinesSample, SAMPLE_ROUTINES, type RoutinesAt } from "../../canvas/gallery/routines";
import { ProjectsSample, SAMPLE_PROJECTS, type ProjectsAt } from "../../canvas/gallery/projects";
import { CanvasBar, CanvasStart } from "../../canvas/client/entry";
import "../../canvas/client/styles.css";
import codexManifest from "../../agent-codex/moss.json";
import codexMark from "../../agent-codex/codex.svg" with { type: "text" };
import claudeMark from "../../agent-claude-code/claude-code.svg" with { type: "text" };
import markOnDark from "../../../../../assets/brand/moss-code/mark/shards-mark-on-dark.svg" with { type: "text" };
import markOnLight from "../../../../../assets/brand/moss-code/mark/shards-mark-on-light.svg" with { type: "text" };
import "../../canvas/client/new-session.css";
import "../../canvas/client/projects.css";
import "../../canvas/client/routines.css";
import type { Story } from "./story";
import { TestLayer, computerView } from "@waifucave/moss-plugin-sdk/ui/testing";
import { OPEN, arrivals, NOW, SEARCH_CARD, removalCard, waitingCard, world, WITH_CHAT_FILES, type WorldOptions } from "./world";

/** A coding session: the user's ask, one run of work folded into a line, and the answer. */
const CODE_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Split the panel host from the panels, and give each panel its own spot so a plugin can replace it."),
  tool(at(0, 15, 2), { name: "Bash", detail: "git status --short", computer: "Studio", output: " M plugins/moss/panel/client/PanelHost.tsx" }),
  tool(at(0, 15, 3), { name: "Edit", detail: "plugins/moss/panel/client/PanelHost.tsx", computer: "Studio", diff: { path: "plugins/moss/panel/client/PanelHost.tsx", added: 41, removed: 12, diffId: "d1" } }),
  tool(at(0, 15, 3), { name: "Edit", detail: "plugins/moss/panel/client/PanelToggles.tsx", computer: "Studio", diff: { path: "plugins/moss/panel/client/PanelToggles.tsx", added: 6, removed: 2, diffId: "d2" } }),
  tool(at(0, 15, 4), { name: "Read", detail: "plugins/moss/shell/client/Window.tsx", computer: "Studio" }),
  tool(at(0, 15, 4), { name: "Grep", detail: "spot: \"panel\"", computer: "Studio" }),
  tool(at(0, 15, 5), { name: "Bash", detail: "bun test plugins/moss/panel", computer: "Studio", output: "16 pass\n0 fail" }),
  bot(
    at(0, 15, 6),
    "Done. The host now holds at most two views, one above the other, and each panel is a plugin of its own:\n\n- **Terminal**, **Changes** and **Files** each fill the `panel` spot, keyed by their name.\n- The session column stays beside the conversation, apart from the two.\n\nThe panel's tests pass. Want me to open a pull request?",
  ),
];

/** Two small pictures an agent looked at: a box with a word in it, empty and filled. */
const SHOTS = [
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABsAMADASIAAhEBAxEB/8QAGwABAQACAwEAAAAAAAAAAAAAAAMBBQIEBgf/xAA2EAEAAQIEBQIDBAoDAAAAAAAAAQIDBBESEwVUY6GiITEGQVEVFyJSFCMkQmFlcYGSpNLi8P/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwD6WAAAAAAAAAAAAAAAAAAAAAAAATMRGc+kCWKmYw9eX/vUGIm7enO3MUW/lVMZzP8AZy2b3MeELUxFNMUx7RGUNVx3jNrhuBv1WL+GqxdvTlZrriZ9Zj92Jz9pzB39m9zHhBs3uY8IcsPibGKomvDX7d6iJymq3XFURP09Hl+OfGv2Rxe/gPs7e2tP49/TnnTE+2mfqD02ze5jwg2b3MeEPFfeP/KP9n/q2/w38Wfb3ELmF/QdjRam5q3dWeUxGWWmPqDfbN7mPCDZvcx4QuAhs3uY8INm9zHhC4CGze5jwg2b3MeELgIbN7mPCDZvcx4QuAhs3uY8INm9zHhC4CGze5jwg2b3MeELgIbN7mPCGKov2vxTVFyiPf0ymHYATpqiqmKqZziWUcPGUXKY9qa5iP4LAJYmJnD1xH9VQHKiqK6Iqp9phreMcFwvE8Leo27NrEXNP7RtRVXGUx8/SfaMvd29u5RVnZqiI/JV7M6sT0e4OWHw1jC0TRhrFuzRM5zTboimJn6+jRcV+DuHcV4jdx2IvYqm7dy1RRXTFPpER86Z+jd6sT0e5qxPR7g8z933COZx3+dH/FseCfC2B4JjK8VhLuJrrrtzbmLtVMxlMxPyiPo2urE9HuasT0e4LiGrE9HuasT0e4LiGrE9HuasT0e4LiGrE9HuasT0e4LiGrE9HuasT0e4LiGrE9HuasT0e4LiGrE9HuasT0e4LkzERnM5RCGrE9HuxNF65P62uIp/LR8wYw050115elVczCxEREZR6QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//9k=",
  "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCABsAMADASIAAhEBAxEB/8QAGwABAAMAAwEAAAAAAAAAAAAAAAMEBgECBQf/xAA5EAACAQIDBwAGCQMFAAAAAAAAAQIDBAURExIhMVNUkqIGFRciQVEHNEJhZYGk0uIUc7EkUnGh8P/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwD6WAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAG0lm9yBFdNq3nl/7eBwnVrPOm1Cn8JNZt/kdtGt1HgiaKUYqK4JZI8rHcZpYbY15UK9tK7p7OVGc03va+ynnweYF/RrdR4IaNbqPBHa3uaF1Bztq9OtBPJypzUkn8txl8c9NfVGL17D1draWz7+vs55xT4bL+YGm0a3UeCGjW6jwRivaP8AhH6n+I9o/wCEfqf4gbXRrdR4IaNbqPBGK9o/4R+p/iab0bxv19h9S6/p9DYquns7e1nkk888l8wL+jW6jwQ0a3UeCJwBBo1uo8ENGt1HgicAQaNbqPBDRrdR4InAEGjW6jwQ0a3UeCJwBBo1uo8ENGt1HgicAQaNbqPBHElXpe85KpBcd2TRYAEcZKUVKLzTOSG3WSqRXCM2l9xMAIrr6vP8v8kpFdfV5/l/kCweZjGC2uJ2taGnRpXFTZ/1GkpTWTXx3PgsuJ6YAit7ahawcLahTowbzcacFFN/PceFivodh2K4jVvritdRq1ctpQnFR3JL4xfyNEAMl7PsI6m+74ftHs+wjqb7vh+01oAyXs+wjqb7vh+09zBMHtsEs52tpOrOE6jqN1Wm82kvgl8j0QAAAAAAAAAAAAHzD6SfSO89aTwa0rVKNvRgtfZ911ZSjnk2nvjsyW7dvbzz3GQwfGb/AAW7jcWFeUHtJzptvYqZZ7pL4re/+M92TA+/AhsrqF7Y293SUlTuKUasVLilJZrP795MBXocav8AcZKRUONX+4yUAdK8HUoyiuL4HcAKNRVIJ8JfaXyZ3IJ0Yzltb4y/3ReTONF86t3AWAV9F86t3DRfOrdwFgFfRfOrdw0Xzq3cBYBX0Xzq3cNF86t3AWAV9F86t3DRfOrdwFgFfRfOrdw0Xzq3cBYBX0Xzq3cNF86t3AWAV9F86t3DRfOrdwGF+kD0RvL69eL4VR1pShlcUov324rdJZvfuSWS37lknm8srg/oZjeJ3caVSzrWdFSWpWuKbgorfvSeTk93BfdnlxPsmi+dW7hovnVu4CS2oUrW2pW1COxSowVOEc28opZJZv7jtOcacHKTyS/7IdF86t3CNCKntScpyXByeeQC3jJQcprKU5OTXyJQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/Z",
];
const edited = (minute: number, files: FileEdit[], more: Partial<ToolCall> = {}): ConversationItem =>
  tool(at(0, 15, minute), { name: "Edit", detail: `/Users/me/projects/moss/${files[0]!.path}`, computer: "Studio", edits: files, ...more });

/** Steps that changed files, laid out like the owner's picture of 2026-12-23: the lines in the row, two pictures at its end, the box. */
const EDIT_ITEMS: ConversationItem[] = [
  user(at(0, 15, 30), "The box on the start page grows by one word at a time. Let it grow by whole lines, on the Mac and on the phone."),
  edited(31, [{ path: "plugins/moss/panel/client/PanelToggles.tsx", added: 2, removed: 3 }]),
  edited(31, [{ path: "plugins/moss/shell/client/window.css", added: 2, removed: 3 }]),
  edited(32, [{ path: "apps/phone/Sources/ComposerView.swift", added: 4, removed: 3 }]),
  edited(32, [{ path: "apps/phone/Sources/PhoneKeys.swift", added: 2, removed: 2 }]),
  tool(at(0, 15, 32), { name: "Read", detail: `/Users/me/projects/moss/shots/empty.jpg`, computer: "Studio", picture: { name: "empty.jpg", url: SHOTS[0]! } }),
  tool(at(0, 15, 33), { name: "Read", detail: `/Users/me/projects/moss/shots/two-lines.jpg`, computer: "Studio", picture: { name: "two-lines.jpg", url: SHOTS[1]! } }),
  tool(at(0, 15, 33), { name: "Bash", detail: "bun test plugins/moss/panel", computer: "Studio", output: "16 pass\n0 fail" }),
  bot(at(0, 15, 34), "The box now grows by whole lines in both places. Its height is taken from the text once a line is full, so nothing moves while you type inside one."),
];

/** A larger turn: files new, gone and renamed, two of one name, one with a long name, one too large to count, and more than the box shows. */
const MANY_EDIT_ITEMS: ConversationItem[] = [
  user(at(0, 15, 40), "Now move the phone's words into one table, and take the old one out."),
  edited(41, [{ path: "apps/phone/Sources/Words.swift", added: 214, removed: 0, change: "added" }], { name: "Write" }),
  edited(41, [{ path: "apps/phone/Sources/ConversationListWithEveryEnvironmentTogether.swift", added: 38, removed: 61 }]),
  edited(42, [
    { path: "plugins/moss/panel/client/index.tsx", added: 1, removed: 0 },
    { path: "plugins/moss/shell/client/index.tsx", added: 0, removed: 9 },
    { path: "apps/phone/Sources/OldWords.swift", added: 0, removed: 187, change: "deleted" },
    { path: "apps/phone/fixtures/words-in-every-language.json" },
    { path: "docs/phone-words.md", added: 12, removed: 2 },
    { path: "apps/phone/Sources/PhoneKeys.swift", added: 3, removed: 3 },
    { path: "apps/phone/Tests/WordsTests.swift", added: 46, removed: 0, change: "added" },
    { path: "plugins/moss/panel/client/PanelToggles.tsx", added: 1, removed: 1 },
  ], { name: "Editing files" }),
  tool(at(0, 15, 44), { name: "Bash", detail: "bun run check:words", computer: "Studio", output: "0 missing" }),
  bot(at(0, 15, 45), "Every word of the phone app is in `Words.swift` now, and the old table is gone."),
];

/** The session's own changes, the files of both turns among them: the panel stands at those of the box it was opened from. */
const EDIT_CHANGES: NonNullable<WorldOptions["changes"]> = [
  { path: "apps/phone/Sources/ConversationListWithEveryEnvironmentTogether.swift", status: "modified", added: 38, removed: 61, hunks: [{ header: "@@ -12,6 +12,6 @@ struct ConversationList", lines: [
    { kind: "context", old: 12, new: 12, text: "  var body: some View {" }, { kind: "del", old: 13, text: "    Text(\"Nothing here yet\")" }, { kind: "add", new: 13, text: "    Text(Words.emptyList)" }, { kind: "context", old: 14, new: 14, text: "  }" },
  ] }] },
  { path: "apps/phone/Sources/ComposerView.swift", status: "modified", added: 4, removed: 3, hunks: [{ header: "@@ -40,4 +40,5 @@", lines: [{ kind: "context", old: 40, new: 40, text: "  let lines = text.lines" }, { kind: "add", new: 41, text: "  let height = lines * lineHeight" }] }] },
  { path: "apps/phone/Sources/OldWords.swift", status: "deleted", added: 0, removed: 187, hunks: [{ header: "@@ -1,187 +0,0 @@", lines: [{ kind: "del", old: 1, text: "enum OldWords {" }] }] },
  { path: "apps/phone/Sources/PhoneKeys.swift", status: "modified", added: 5, removed: 5, hunks: [{ header: "@@ -8,1 +8,1 @@", lines: [{ kind: "del", old: 8, text: "  static let send = \"Send\"" }, { kind: "add", new: 8, text: "  static let send = Words.send" }] }] },
  { path: "apps/phone/Sources/Words.swift", status: "added", added: 214, removed: 0, hunks: [{ header: "@@ -0,0 +1,214 @@", lines: [{ kind: "add", new: 1, text: "enum Words {" }, { kind: "add", new: 2, text: "  static let emptyList = \"Nothing here yet\"" }, { kind: "add", new: 3, text: "  static let send = \"Send\"" }] }] },
  { path: "apps/phone/Tests/WordsTests.swift", status: "added", added: 46, removed: 0, hunks: [{ header: "@@ -0,0 +1,46 @@", lines: [{ kind: "add", new: 1, text: "import Testing" }] }] },
  { path: "apps/phone/fixtures/words-in-every-language.json", status: "modified", added: 9_120, removed: 0, tooLarge: true },
  { path: "docs/phone-words.md", status: "modified", added: 12, removed: 2, hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [{ kind: "del", old: 1, text: "# Words" }, { kind: "add", new: 1, text: "# The phone's words" }] }] },
  { path: "plugins/moss/panel/client/PanelToggles.tsx", status: "modified", added: 3, removed: 4, hunks: [{ header: "@@ -21,1 +21,1 @@", lines: [{ kind: "del", old: 21, text: "  return (" }, { kind: "add", new: 21, text: "  return available && (" }] }] },
  { path: "plugins/moss/panel/client/index.tsx", status: "modified", added: 1, removed: 0, hunks: [{ header: "@@ -4,0 +5,1 @@", lines: [{ kind: "add", new: 5, text: "export * from \"./words\";" }] }] },
  { path: "plugins/moss/shell/client/index.tsx", status: "modified", added: 0, removed: 9, hunks: [{ header: "@@ -30,1 +29,0 @@", lines: [{ kind: "del", old: 30, text: "export { oldWords } from \"./old-words\";" }] }] },
  { path: "plugins/moss/shell/client/window.css", status: "modified", added: 2, removed: 3, hunks: [{ header: "@@ -9,1 +9,1 @@", lines: [{ kind: "del", old: 9, text: "  min-height: 52px;" }, { kind: "add", new: 9, text: "  min-height: 1lh;" }] }] },
];

/** A coding session whose last reply carries a choice in OpenUI (two buttons): a press sends the button's words. */
const CHOICE_ITEMS: ConversationItem[] = [
  ...CODE_ITEMS.slice(0, -1),
  bot(at(0, 15, 6), `Done: the host and the panels are split. Which should I do next?\n\n${openuiBlock(`root = Card([Buttons([Button("Open the pull request"), Button("Add the panel tests")])])`)}`),
];

/** A longer session, laid out like the reference shots: enough to scroll under the title bar. */
const LONG_ITEMS: ConversationItem[] = [
  user(at(0, 13, 40), "Before the panels: the gallery job went red on Windows last night. Can you see why?"),
  tool(at(0, 13, 40), { name: "Bash", detail: "gh run view --log-failed", computer: "Studio", output: "test · windows-2025  panel-files › filter › a name under a subfolder\nexpected 1 match, got 0" }),
  tool(at(0, 13, 41), { name: "Read", detail: "plugins/moss/panel-files/client/filter.ts", computer: "Studio" }),
  bot(
    at(0, 13, 42),
    "It's the files filter. It splits paths on `/` only, so on Windows a name inside a subfolder never matched:\n\n- `visiblePaths` now splits on either separator\n- a new test covers a Windows path\n- no other part splits paths itself\n\nThe rest of the run was green. I'll push the fix with the panels, since they share the branch.",
  ),
  user(at(0, 13, 44), "Good. Then start on the panels."),
  tool(at(0, 13, 44), { name: "Edit", detail: "plugins/moss/panel-files/client/filter.ts", computer: "Studio", diff: { path: "plugins/moss/panel-files/client/filter.ts", added: 3, removed: 1, diffId: "d0" } }),
  tool(at(0, 13, 45), { name: "Bash", detail: "bun test plugins/moss/panel-files", computer: "Studio", output: "21 pass\n0 fail" }),
  bot(at(0, 13, 45), "Fixed, and the files tests pass. The panels next: I'll keep each one a plugin of its own, so the browser can arrive later from [its own plugin](https://github.com/waifucave/moss/pulls) without the host changing."),
  ...CODE_ITEMS,
];

/** A side chat beside that session: asked about its answer, while its agent goes on. */
const SIDE_ITEMS: ConversationItem[] = [
  user(at(0, 15, 8), "\u201cThe session column stays beside the conversation, apart from the two.\u201d\n\nWhy isn't it a panel like the others?"),
  tool(at(0, 15, 8), { name: "Read", detail: "plugins/moss/shell/client/Window.tsx", computer: "Studio" }),
  bot(at(0, 15, 9), "Because it is about the session, not about its files. It says where the session runs and what it changed, so it is of use whichever panel is open.\n\nAs a panel it would have to give way to the terminal."),
  user(at(0, 15, 10), "And if I want it away?"),
  bot(at(0, 15, 10), "Its button in the bar hides it. The panels keep their places."),
];
const sideChat = (id: string, title: string, ago: number): SessionView => ({ id, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/projects/moss", title, model: "openai/gpt-6", effort: "high", level: "read-only", sideOf: "session-panels", status: "idle", startedAt: NOW - ago, updatedAt: NOW - ago });
const beside = (start: Partial<ShellStart>, more: Partial<ScreenConfig> = {}): ScreenConfig => ({
  start: { route: CODE_TAB, ...start },
  world: {
    transcripts: { "session-panels": { items: CODE_ITEMS }, "side-column": { items: SIDE_ITEMS } }, beside: { branches: "answer", sideChats: true },
    extraSessions: [sideChat("side-column", "Why the column stays apart", 60_000), sideChat("side-names", "What the spots are called", 900_000), sideChat("side-tests", "Which tests cover two panels, one above the other", 1_800_000)],
  },
  ...more,
});

/** The coding agent's own transcript: Alpha's ask, its run, its answer. */
const AGENT_ITEMS: ConversationItem[] = [
  user(at(0, 10, 1), "Dates in the CSV export come out a day early for anyone east of UTC. Find out why and fix it in ~/projects/garden-planner."),
  tool(at(0, 10, 2), { name: "Grep", detail: "toISOString src/export", computer: "Studio", output: "src/export/csv.ts:41:  row.date.toISOString().slice(0, 10)," }),
  tool(at(0, 10, 2), { name: "Read", detail: "src/export/csv.ts", computer: "Studio" }),
  tool(at(0, 10, 3), { name: "Edit", detail: "src/export/csv.ts", computer: "Studio", diff: { path: "src/export/csv.ts", added: 4, removed: 2, diffId: "a1" } }),
  tool(at(0, 10, 4), { name: "Bash", detail: "bun test src/export", computer: "Studio", output: "9 pass\n0 fail" }),
  bot(
    at(0, 10, 5),
    "Found it. The export wrote each date with `toISOString()`, which turns local midnight into the day before for anyone east of UTC. It now writes the date as it was entered:\n\n- `src/export/csv.ts` formats dates in the planner's own time zone\n- a new test covers a date entered in Tokyo\n\nThe export's tests pass. I'm checking the import side for the same mistake next.",
  ),
];

/** The approval story after the answer: the same ask, the card answered (Allow), the command run, and the agent's reply. */
const APPROVAL_ANSWERED: ConversationItem[] = [
  ...APPROVAL_PENDING.slice(0, 3),
  tool(at(0, 16, 2), { name: "Bash", detail: "git push origin main --force-with-lease", computer: "Studio", output: "To origin main\n + c2002b2...c2002b2 main -> main (forced update)" }),
  approval(at(0, 16, 3), { cardId: "card-push-answered", state: "approved", answeredOn: "Studio" }),
  bot(at(0, 16, 4), "Pushed. main now points at c2002b2, and the remote branch was only moved forward from what I had fetched."),
];

/** A long session with a card waiting in it and more after it, so the transcript scrolls past the card. */
const CARD_UNDER_BAR_ITEMS: ConversationItem[] = [
  ...LONG_ITEMS,
  ...APPROVAL_PENDING,
  user(at(0, 16, 3), "While that waits: did the docs build pass?"),
  tool(at(0, 16, 3), { name: "Bash", detail: "bun run docs:build", computer: "Studio", output: "built 42 pages in 6.1 s\nno broken links" }),
  tool(at(0, 16, 4), { name: "Bash", detail: "bun run docs:check-links --external", computer: "Studio", output: "checked 318 links\n2 redirects" }),
  bot(
    at(0, 16, 4),
    "Yes. The docs build is green:\n\n- 42 pages, built in about six seconds\n- no broken links inside the docs\n- two outside links redirect, both to the same pages under a new address\n- the plugin pages list all nine parts\n- the screenshots in the gallery guide are from this week\n\nI'll update the two redirected links after the push, so the build doesn't have to follow them.",
  ),
  user(at(0, 16, 5), "Fine. And the release notes?"),
  bot(at(0, 16, 6), "Drafted, not published. They cover the panels as plugins, the sidebar plugin, the Files panel for code sessions, and the hidden-character marks in the changes and files views. I'll put them up once the push is through and CI is green on all three systems."),
  user(at(0, 16, 7), "Add a line about the terminal's paste, too."),
  bot(
    at(0, 16, 7),
    "Added under the terminal:\n\n> A paste never goes in as keystrokes. It arrives whole, and MOSS asks before a paste of several lines runs. On Windows and Linux, Ctrl+V and Ctrl+Shift+V paste; on macOS, ⌘V.\n\nThat's the last of the notes. Everything else waits on your answer to the push.",
  ),
];

/** The layers at their worst: the longest card, and two cards waiting at once, each with the transcript going on after it (so it scrolls under them). */
const LONG_OPTIONS = [{ id: "allow_once", kind: "approve" as const }, { id: "allow_always", kind: "approve" as const, remember: "always" as const }, { id: "deny", kind: "deny" as const }];
const AFTER_CARDS: ConversationItem[] = CARD_UNDER_BAR_ITEMS.slice(LONG_ITEMS.length + APPROVAL_PENDING.length);
const CARD_LONG_ITEMS: ConversationItem[] = [
  ...LONG_ITEMS,
  ...APPROVAL_PENDING.slice(0, 4),
  approval(at(0, 16, 2), { cardId: LONG_CARD, computer: "Studio", options: LONG_OPTIONS }),
  ...AFTER_CARDS,
];
const CARDS_TWO_ITEMS: ConversationItem[] = [
  ...LONG_ITEMS,
  ...APPROVAL_PENDING,
  approval(at(0, 16, 2), { cardId: THIRD_CARD, computer: "Studio", options: LONG_OPTIONS }),
  ...AFTER_CARDS,
];
const CARDS_THREE_ITEMS: ConversationItem[] = [
  ...LONG_ITEMS,
  ...APPROVAL_PENDING,
  approval(at(0, 16, 2), { cardId: LONG_CARD, computer: "Studio", options: LONG_OPTIONS }),
  approval(at(0, 16, 2), { cardId: THIRD_CARD, computer: "Studio", options: LONG_OPTIONS }),
  ...AFTER_CARDS,
];

// -------------------------------------------------------------------------------------------------
// An add-on plugin, for the add-ons screen: it adds to the parts without replacing them (spec §5.5)
// -------------------------------------------------------------------------------------------------

const TarotButton: EntryComponent = () => (
  <button type="button" className="cl-panel-toggle story-addon-button" aria-label="Draw a card" title="Draw a card">
    ✦
  </button>
);
const UsageStatus: EntryComponent = () => <span className="story-addon-status">Usage today: 42% of your budget · resets at midnight</span>;
const Reactions: EntryComponent = ({ props }) =>
  (props.item as { kind?: string } | undefined)?.kind === "bot" ? (
    <div className="story-addon-reactions" aria-label="Reactions">
      <span>👍 2</span>
      <span>✨ 1</span>
    </div>
  ) : null;
const Badge: EntryComponent = () => null;

// The real Browser panel (browser-view) over a stand-in browser that holds one empty tab: the screen shows what a person sees with the plugin on.
const REAL_BROWSER_PLUGIN: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "browser-view",
  capabilities: ["browser", "sessions.read", "computers.read"],
  components: { BrowserPanel: BrowserPanel as EntryComponent },
  entries: [{ id: "panel-browser", key: "browser", spot: "panel", component: "BrowserPanel", pluginName: browserManifest.name, order: 100, fields: { title: "Browser" } }],
};

const TAROT: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "tarot-panel",
  capabilities: ["conversation.read"],
  components: { TarotButton, UsageStatus, Reactions, Badge },
  entries: [
    { id: "usage", spot: "status", component: "UsageStatus" },
    { id: "reactions", spot: "conversation.message.extra", component: "Reactions" },
    { id: "app", spot: "sidebar.app", component: "Badge", fields: { title: "Tarot", opens: "tarot" } },
  ],
};

// -------------------------------------------------------------------------------------------------
// The screens
// -------------------------------------------------------------------------------------------------

interface ScreenConfig {
  start: ShellStart;
  world?: WorldOptions;
  /** Words typed into the composer and sent with its Send button once the screen has drawn: the screen then shows what the real
   *  composer does with the refusal the world gives (the page that takes the pictures can't press anything itself). */
  pressSend?: string;
  /** Words typed into the composer the same way and left there: the send button wears the colour of the person's shard. */
  draft?: string;
  /** The label of a button in a reply's interface that the picture-taker presses with a real click before the shot (shoot.mjs; a reply's
   *  button acts only on the person's own input, which the page itself can't make): the screen then shows what the real conversation
   *  does with the refusal the world gives. Named on the screen's holder as `data-press-choice`. */
  pressChoice?: string;
  /** Words typed into the search window. */
  find?: string;
  /** What the page itself presses once the screen has drawn, one after the other: a selector, or `=` and the words of a menu's row. For menus
   *  in menus and what lies two presses deep; the holder counts them as `data-opened`. */
  opens?: readonly string[];
  /** After the screen has drawn, the tab strip is scrolled to its middle (the picture-taker can't scroll it itself). */
  scrollTabs?: "middle";
  /** After the screen has drawn, the conversation is read back to the row that begins with these words; then what `world.comes` holds back comes. */
  readBack?: string;
  /** The panel's edge (its drag handle) has the keyboard focus when the picture is taken (shoot.mjs focuses it just before the shot; one focus at a
   *  time on a page). Named on the holder as `data-focus-edge`. */
  focusEdge?: boolean;
  /** What the pointer (or the keyboard) does just before the picture is taken (shoot.mjs, a real mouse): rest on something, press it, or press and drag it.
   *  `target` is a selector inside the story; `y` is where on it, as a share of its height (a divider is the window's height); `dx` drags that far.
   *  Named on the holder as `data-act`. */
  act?: { kind: "hover" | "press" | "drag" | "focus" | "tab" | "mark"; target: string; y?: number; dx?: number; closes?: string };
  /** A session window (`app.root`'s `session`): the window shows this one session. */
  windowSession?: string;
  /** The sessions in windows of their own, as the app tells the main window's shell. */
  elsewhere?: string[];
  /** What the app tells the shell while an approval card waits: the sessions of its bell's list, minutes ago each. */
  bell?: { id: string; title: string; minutes: number; side?: true }[];
  /** What of the panel floats in a small window, as the app tells the shell. */
  floating?: FloatingNow;
  /** The window is small in a corner while an agent works with the screen. */
  small?: boolean;
}

const PanelStub: EntryComponent = () => <div style={{ padding: 16 }}>A plugin's panel</div>;
// The plugins' panels are read from their real manifests (id, name, each panel's key, title and icon), so the bar here draws what the app does.
type PanelManifest = { id?: string; name: string; contributes: { ui: { spot: string; key?: string; title?: string; icon?: string }[] } };
const addedPanels = (pluginId: string, manifest: PanelManifest, order: number): NonNullable<WorldOptions["extra"]>[number] => ({
  pluginId,
  components: { PanelStub },
  entries: manifest.contributes.ui.filter((e) => e.spot === "panel" && e.key !== undefined && e.title !== undefined).map((e) => ({ id: `panel-${e.key}`, key: e.key!, spot: "panel", component: "PanelStub", pluginName: manifest.name, order, fields: { title: e.title!, ...(e.icon !== undefined ? { icon: e.icon } : {}) }, when: { session: ["coding"] } })),
});
/** The window has the browser plugin's panel, as the app has (a stand-in under the stock `browser` key): its button is in the bar, and the picker and
 *  the + menu list it. */
/** What the library's New makes: the editors' entries, without the editors. */
const LIBRARY_EDITORS: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "office", capabilities: ["files"], components: { Edit: () => null },
  entries: ([["Documents", "docx"], ["Sheets", "xlsx"], ["Slides", "pptx"], ["Vector", "svg"], ["Design", "figcraft"]] as const).map(([title, makes]) => ({ id: `edit-${makes}`, spot: "file.edit", component: "Edit", fields: { title, extensions: [makes], makes } })),
};
const BROWSER_PLUGIN: NonNullable<WorldOptions["extra"]>[number] = {
  pluginId: "moss/browser-view",
  components: { PanelStub },
  entries: [{ id: "panel-browser", key: "browser", spot: "panel", component: "PanelStub", fields: { title: "Browser" } }],
};
const CODE_TAB = { route: "agent", params: { session: "session-panels" } };
const code = (panels: string[], items: readonly ConversationItem[] = CODE_ITEMS): ScreenConfig => ({ start: { route: CODE_TAB, panels }, world: { transcripts: { "session-panels": { items } } } });
/** The session's agent opened a terminal beside it: with the panel open, and with it closed. */
const agentTerminal = (open: boolean): ScreenConfig => {
  const own = code(open ? ["files"] : [], [...CODE_ITEMS, { id: "opened", kind: "tool", at: at(0, 15, 34), call: { callId: "opened", name: "mcp__moss_0123456789abcdef__Terminal", status: "succeeded", output: "tab_1_a is open beside the conversation, running.", opened: { title: "Sign in", tab: "tab_1_a" } } } as ConversationItem,
    bot(at(0, 15, 35), "It asks how you want to sign in. Answer it in the terminal; I go on once it says you are in.")]);
  // (It stands beside the files, with its sign, until its line in the conversation is pressed.)
  return { ...own, ...(open ? { opens: [".cl-conv-tools[data-kind=terminal] button"] } : {}), world: { ...own.world, sessionExtras: { "session-panels": { terminals: [{ id: "tab_1_a", title: "Sign in", running: true }], shows: { n: 1, what: "terminal", tab: "tab_1_a" } } } } };
};
export function CodeConversation({ items }: { items: ConversationItem[] }) {
  return <Screen config={code([], items)} backdrop />;
}

/** The card first (a press on it does nothing), then Settings from the person's menu: asked for together, Settings was now and then there first. */
const CARD_THEN_SETTINGS = [".cl-conv__unit[data-pending]", ".cl-sidebar__account", "=Settings"];

function Screen({ config, backdrop }: { config: ScreenConfig; backdrop?: boolean }) {
  // One world per screen for its life: a new one each render would start every part's loads again.
  const [runtime] = useState(() => {
    // Every window has a browser panel, as the app has: the stand-in where the screen brings none of its own.
    const extra = config.world?.extra ?? [];
    const runtime = world(extra.some((x) => x.entries.some((e) => e.key === "browser")) ? config.world : { ...config.world, extra: [BROWSER_PLUGIN, ...extra] });
    if (backdrop) runtime.context = { ...runtime.context, material: "vibrancy" };
    return runtime;
  });
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (config.scrollTabs === undefined) return;
    // Once the strip has its width (and again a little later, after the bar settles): to the middle of what it holds.
    const timers = [500, 1500].map((ms) => setTimeout(() => {
      const box = holder.current?.querySelector<HTMLElement>(".cl-tabs__scroll");
      if (box) box.scrollLeft = (box.scrollWidth - box.clientWidth) / 2;
    }, ms));
    return () => timers.forEach(clearTimeout);
  }, [config.scrollTabs]);
  useEffect(() => {
    if (config.readBack === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (left: number): void => {
      timer = setTimeout(() => {
        const box = holder.current?.querySelector<HTMLElement>(".cl-conv__viewport");
        const row = [...(box?.querySelectorAll<HTMLElement>(".cl-conv__column > .cl-conv__unit") ?? [])].find((r) => r.textContent!.trim().startsWith(config.readBack!));
        if (!box || !row) { if (left > 0) attempt(left - 1); return; }
        box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 110;
        timer = setTimeout(() => arrivals.get(runtime)?.(), 100);
      }, 200);
    };
    attempt(50);
    return () => clearTimeout(timer);
  }, [config.readBack, runtime]);
  const words = config.pressSend ?? config.draft, send = config.pressSend !== undefined;
  useEffect(() => {
    if (words === undefined) return;
    let press: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The composer comes when its plugin has drawn: looked for every 200 ms (for up to 10 s), then typed into and sent once.
    const attempt = (left: number): void => {
      timer = setTimeout(() => {
        const box = holder.current?.querySelector<HTMLTextAreaElement>(".cl-composer textarea");
        if (!box) { if (left > 0) attempt(left - 1); return; }
        // The same typing and the same click a person makes: React hears the input event, and Send is the composer's own button.
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, words);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        if (send) press = setTimeout(() => holder.current?.querySelector<HTMLButtonElement>('.cl-composer button[aria-label="Send"]')?.click(), 50);
      }, 200);
    };
    attempt(50);
    return () => { if (timer !== undefined) clearTimeout(timer); if (press !== undefined) clearTimeout(press); };
  }, [words, send]);
  useEffect(() => {
    if (config.find === undefined) return;
    const timer = setInterval(() => {
      const field = holder.current?.querySelector<HTMLInputElement>(".cl-search__field");
      if (!field) return;
      clearInterval(timer);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, config.find);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }, 200);
    return () => clearInterval(timer);
  }, [config.find]);
  const opens = config.opens;
  useEffect(() => {
    if (opens === undefined) return;
    let next = 0, timer: ReturnType<typeof setTimeout> | undefined;
    // One look at a time, and the next only after it: a page with many of these stays as quick as without.
    const look = (left: number): void => {
      timer = setTimeout(() => {
        const what = opens[next]!;
        const found = what.startsWith("=")
          ? [...holder.current?.getElementsByClassName("cl-menu__label") ?? []].find((e) => e.textContent === what.slice(1))
          : holder.current?.querySelector(what);
        if (!found) { if (left > 0) look(left - 1); return; }
        // The row's or the pill's own button: a press on its words is a press on it.
        (found.closest<HTMLElement>("button") ?? (found as HTMLElement)).click();
        holder.current!.dataset.opened = String(++next);
        if (next < opens.length) look(40);
      }, 250);
    };
    look(40);
    return () => clearTimeout(timer);
  }, [opens]);
  return (
    <div ref={holder} style={{ display: "contents" }} {...(opens !== undefined ? { "data-opens": opens.length } : {})} {...(config.pressChoice !== undefined ? { "data-press-choice": config.pressChoice } : {})} {...(config.focusEdge ? { "data-focus-edge": "" } : {})} {...(config.act !== undefined ? { "data-act": JSON.stringify(config.act) } : {})}>
      <TestLayer runtime={runtime}>
        <Spot name="app.root" props={{ translucent: true, start: config.start, ...(config.windowSession !== undefined ? { session: config.windowSession } : {}), ...(config.elsewhere !== undefined ? { elsewhere: config.elsewhere } : {}), ...(config.bell !== undefined ? { waiting: config.bell.map((w) => ({ id: w.id, open: w.id, title: w.title, since: Date.now() - w.minutes * 60_000, ...(w.side ? { side: true } : {}) })) } : {}), ...(config.floating !== undefined ? { floating: config.floating, onWindow: () => {} } : {}), ...(config.small === true ? { small: true, onWindow: () => {} } : {}) }} />
      </TestLayer>
    </div>
  );
}

/** What each screen is about: the selector(s) of its subject inside the story. shoot.mjs fails a screen whose subject element is missing, has no size or draws
 *  nothing; a screen listed nowhere here fails the gallery's build, so every screen names one. */
const SUBJECTS: Record<string, string | readonly string[]> = {
  "look-session-icons": [".cl-sidebar", ".cl-tabs__scroll [data-agent-mark=mask]", ".cl-tab__agent [data-status=done]"],
  "look-closing": ".cl-closing", "look-input": ".cl-conv-input", "look-input-plan": [".cl-conv-input", ".cl-composer__plan"],
  "look-input-later": ".cl-conv-input", "look-input-back": ".cl-conv-input",
  "browser-did-not-load": ".cl-browser__placeholder",
  "refused-page": ".cl-window__main .moss-part-missing",
  "refused-panel": ".cl-window__panel .moss-part-missing",
  "chrome-card": ".cl-conv__unit[data-pending]", "chrome-refused": ".cl-conv__unit[data-pending]", "chrome-permissions": ".cl-conv__unit[data-pending]", "chrome-connect": ".cl-conv__unit[data-pending]", "chrome-add": ".cl-conv__unit[data-pending]", "chrome-in-use": ".cl-conv__viewport",
  "browser-servers": ".cl-browser__placeholder",
  "polish-panel-closed": ".cl-window__toggles",
  "polish-panel-open": ".cl-window__panel .cl-panel-tabs",
  "polish-panel-full": ".cl-window__panel .cl-panel-tabs",
  "polish-sidebar-hidden": ".cl-window__reveal",
  "polish-sidebar-hidden-waiting": ".cl-window__reveal",
  "polish-sidebar-hidden-panel": ".cl-window__reveal",
  "polish-panel-full-card": ".cl-window__panel .cl-panel-tabs",
  "polish-plus-menu": ".cl-window__panel .cl-panel-tabs",
  "polish-picker": ".cl-window__panel .cl-panel-tabs",
  "polish-divider-sidebar-high": ".cl-sidebar",
  "polish-divider-sidebar-low": ".cl-sidebar",
  "polish-divider-panel-high": ".cl-window__panel",
  "polish-divider-panel-low": ".cl-window__panel",
  "polish-divider-drag": ".cl-window__panel",
  "polish-sidebar-drag": ".cl-sidebar",
  "polish-tab-hover": ".cl-tabs__scroll",
  "polish-tab-too-long": ".cl-tabs__scroll",
  "polish-names": [".cl-sidebar", ".cl-tabs__scroll"],
  "polish-compact": ".cl-window__panel .cl-panel-tabs",
  "polish-compact-narrow": ".cl-window__panel .cl-panel-tabs",
  "polish-sidebar-default": ".cl-sidebar",
  "polish-long-names": ".cl-session",
  "polish-long-names-files": ".cl-files",
  "polish-sidebar-kept": ".cl-sidebar",
  "look-update": ".cl-sidebar__update", "look-update-waiting": ".cl-sidebar__update", "look-account-least": ".cl-sidebar__account-plan",
  "polish-sidebar-least": ".cl-sidebar",
  "polish-frames": ".cl-window__panel",
  code: ".cl-session__section:first-child", "agent-ends": ".cl-session__section:last-child", tasks: ".cl-tasks", "session-menu": ".cl-sidebar__scroll", "session-environment": ".cl-composer", terminal: ".cl-term", diff: ".cl-diff", browser: ".cl-browser-panel", files: ".cl-files", "two-panels": ".cl-window__panel .cl-panel-tabs",
  settings: ".cl-settings", "settings-waits": "[data-over-waits]", "settings-pending-card": ".cl-settings", languages: ".cl-languages",
  "approval-answered": ".cl-conv__viewport", approval: ".cl-conv__unit[data-pending]", "cards-two": ".cl-conv__unit[data-pending]", "cards-three": ".cl-conv__unit[data-pending]", "card-long": ".cl-conv__unit[data-pending]",
  "owner-session": ".cl-session", "owner-files": ".cl-files", "look-live": ".cl-conv-tools__live", "look-live-open": ".cl-conv-tools__live", "look-live-printed": ".cl-conv-tools__live", "look-tabs": ".cl-window__panel .cl-panel-tabs", "look-tab-cross": ".cl-tabs__scroll", "look-note": ".cl-conv-approval__note", "look-note-left": ".cl-conv-left-note", "look-note-left-long": ".cl-conv-left-note", "look-note-open": ".cl-conv__unit[data-pending]", "look-tab-cross-panel": ".cl-window__panel .cl-panel-tabs", "look-outputs": ".cl-library__cell", "look-output-open": ".cl-library__beside", "look-answer": ".cl-conv-bot", "look-agent-terminal": ".cl-term", "look-agent-terminal-closed": ".cl-panel-toggle[data-news]", "look-proposed": ".cl-conv-proposal", "look-proposed-knows": ".cl-conv-proposal", "look-edits": ".cl-conv-edits", "look-edits-many": ".cl-conv-edits", "look-edits-panel": ".cl-conv-edits", "look-edits-turn": ".cl-conv-edits", "look-short": ".cl-conv-tools", "look-new-running": ".cl-conv", "look-new-done": ".cl-conv", "look-new-line": ".cl-conv-new", "look-pins": ".cl-session__pin", "look-next": ".cl-composer__next", "look-question-menu": ".cl-conv-ask", "look-every-step": ".cl-conv-tools__calls", "look-nested": ".cl-sidebar__scroll", "look-account": ".cl-sidebar__scroll", "look-changes-files": ".cl-diff", "look-changes-menu": ".cl-diff", "look-panel-start": "[data-panel-option=diff]", "look-bell-card": ".cl-bell__button", "look-ring": ".cl-tab[data-selected]", "look-level": ".cl-composer__level[data-own]", "side-chat": ".cl-side .cl-conv-send-on", "side-chat-marked": ".cl-side .cl-conv-md", "side-chat-new": ".cl-conv__viewport", "side-chat-answer": ".cl-conv-bot", "side-chat-options": "[data-panel-option=side-chat]", "branch-place": ".cl-conv-bot", "look-shard-own": ".cl-composer__box", "look-shard-gold": ".cl-composer__box", "card-under-bar": ".cl-conv__unit[data-pending]", "look-float": "[data-panel-float]:not(:disabled)", "look-float-empty": "[data-panel-float]:disabled",
  "labels-plain": ".cl-session__task", "labels-made": ".cl-session__task",
  "sections-grip": '[data-section="outputs"]', "sections-own": '.cl-session__section:first-child[data-section="changes"]',
  "settings-plugins": ".cl-settings", "settings-keys": ".cl-settings", "settings-levels": ".cl-settings", "settings-devices": ".cl-settings", "settings-device-away": ".cl-settings__card", "settings-screen": ".cl-settings", "settings-device-item": ".cl-settings",
  "plugins-installed": ".cl-plugin-index", "plugins-detail": ".cl-plugin-index", "plugin-index": ".cl-plugin-index", "plugin-index-for-panel": ".cl-plugin-index",
  library: ".cl-library__cell", "library-file": ".cl-conv-file:not([data-small])", archive: ".cl-archive", "archive-session": ".cl-conv__viewport", "agent-tab": ".cl-conv__viewport",
  whole: [".cl-sidebar", ".cl-window__panel .cl-panel-tabs"], "whole-model": ".cl-menu", "whole-session": ".cl-menu",
  "menu-effort": ".cl-menu[data-second]", "menu-models": ".cl-menu[data-second]", "menu-add-level": ".cl-menu[data-second]", "menu-add-plugins": ".cl-menu[data-second]", "menu-folder": ".cl-menu", "menu-branch": ".cl-menu",
  "menu-session-move": ".cl-menu[data-second]", "menu-session-more": ".cl-menu[data-second]", "menu-session-nest": ".cl-menu[data-third]", "session-nested": '[data-session="session-panels"]', "menu-session-top": ".cl-menu[data-third]", "outside-list": ".cl-menu", "outside-looking": ".cl-menu", "outside-none": ".cl-menu", "step-open": ".cl-conv-call__body, .cl-conv-tools__calls, .cl-conv-tools[data-open]", "message-open": ".cl-conv-folded", "task-open": ".cl-tasks__inside", "task-transcript": ".cl-tasks-one",
  "main-unreachable": ".cl-sidebar", "send-refused": ".cl-composer", "choice-refused": ".cl-conv__viewport", addons: ".story-addon-status",
  "own-panels-900": ".cl-panel-toggles--own", "own-panels-1024": ".cl-panel-toggles--own", "own-panels-1440": ".cl-panel-toggles--own", "own-panels-other-900": ".cl-panel-toggles--own",
  "own-panels-menu-1440": ".cl-panel-toggles--own", "own-panels-corner-office-1024": ".cl-panel-toggles--own", "own-panels-corner-creative-1024": ".cl-panel-toggles--own",
  "tabs-one": ".cl-tabs__scroll", "tabs-five": ".cl-tabs__scroll", "tabs-alike-four": ".cl-tabs__scroll", "tabs-alike-seven": ".cl-tabs__scroll", "tabs-many": ".cl-tabs__scroll", "tabs-many-rest": ".cl-tabs__scroll", "tabs-many-middle": ".cl-tabs__scroll", "tabs-many-end": ".cl-tabs__scroll",
  "tabs-canvas": ".cl-new-session",
  "new-session": ".cv-start__box", "new-session-news": ".cv-start__news", "new-session-waiting": ".cl-waiting__card", "new-session-folder": ".cv-start__menu", "new-session-where": ".cv-start__menu", "new-session-environment": ".cv-start__menu", "new-session-model": ".cv-start__menu",
  "chat-folder": ".cv-start__menu", "chat-start": ".cv-start__box", "chat-start-windows": ".cv-start__line", "chat-private-start": ".cv-start__line", "chat-private": ".cl-conv__private", "chat-private-close": ".cl-confirm__box", "chat-empty": ".cl-composer", "chat-file": ".cl-conv__viewport", "chat-code": ".cl-conv__viewport", "chat-edit": ".cl-conv__viewport", "chat-read-only": ".cl-conv__viewport", "chat-library": ".cl-library__cell", "chat-library-file": ".cl-conv-file:not([data-small])",
  "session-window": ".cl-tabs", "session-window-main": ".cl-sidebar",
  "panel-edge-rest": ".cl-files", "panel-edge-focused": ".cl-files", "panel-edge-kept": ".cl-files", "panel-edge-narrow-680": ".cl-files",
};
const subjectOf = (id: string): string | readonly string[] => {
  const s = SUBJECTS[id];
  if (s === undefined) throw new Error(`screen ${id} names no subject (add it to SUBJECTS in screens.tsx)`);
  return s;
};

const SIZES = [
  { tag: "1440", width: 1440, height: 900 },
  { tag: "1024", width: 1024, height: 700 },
] as const;

/** The M1 screens, now through the runtime. */
const SCREENS: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "card-long", title: "The longest waiting card", notes: "The longest card the stock card draws, at the conversation's end. Its height is its words' up to the room under the bar; past that it scrolls inside itself. The gallery job checks that its buttons are inside its box, that its edge is a fade in the surface token, and that a line under the bar does not read through the bar.", config: { start: { route: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CARD_LONG_ITEMS, running: true } }, cards: [waitingCard(LONG_CARD, "session-panels")] } } },
  { id: "cards-three", title: "Three waiting cards: the oldest keeps its words, the others fold", notes: "Three cards wait at once. The oldest shows its title, what it asks and its buttons; when the room cannot hold every card whole, the later ones fold to their title, their buttons and a press, Show what it asks, that gives that card the words and folds the first. The gallery job presses it.", config: { start: { route: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CARDS_THREE_ITEMS, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels"), waitingCard(LONG_CARD, "session-panels"), waitingCard(THIRD_CARD, "session-panels")] } } },
  { id: "cards-two", title: "Two waiting cards", notes: "Two cards wait at once, one after the other at the conversation's end; each shows its buttons, and the transcript fades under the first.", config: { start: { route: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CARDS_TWO_ITEMS, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels"), waitingCard(THIRD_CARD, "session-panels")] } } },
  { id: "code", title: "The code side, a run folded into one line", notes: "A coding session with the session column open: where it runs (the environment and its level), context, connectors, outputs, changes.", config: code(["session"]) },
  {
    id: "agent-ends",
    title: "The session column's agents, each way an agent can end",
    notes: "The coding session with its column open: the Agents list holds eight child agents, in order Running, Needs you, Finished, Stopped, Stalled, Failed, Crashed, Needs sign-in, each in the words every other part uses (session-words).",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: {
        transcripts: { "session-panels": { items: CODE_ITEMS } },
        extraSessions: ([
          { status: "prompting" }, // Running
          { status: "prompting", needsYou: { cards: 1, questions: 0 } }, // Needs you
          { status: "idle" }, // Finished
          { status: "stopped" }, // Stopped
          { status: "idle", failure: "stalled" }, // Stalled
          { status: "failed" }, // Failed
          { status: "idle", failure: "crashed" }, // Crashed
          { status: "idle", failure: "sign-in" }, // Needs sign-in
        ] as Partial<SessionView>[]).map((extra, i) => ({ id: `end-${i}`, kind: "agent" as const, parent: "session-panels", computer: "Studio", backend: "Codex", title: `Agent ${i + 1}`, startedAt: NOW - 3_600_000, updatedAt: NOW - 600_000, status: "idle" as const, ...extra })),
      },
    },
  },
  { id: "session-menu", title: "A session's menu", notes: "From the row's three dots, within the sidebar: its pull request, pin and rename, what can be copied, archive and delete, each with the letter that does it.", config: { ...code([]), act: { kind: "press", target: '[data-session-menu="session-docs"]' } } },
  { id: "session-environment", title: "The environment under the box", notes: "A press on the environment's name: where the session works, and the person's other environments to go on in.", config: { ...code([]), act: { kind: "press", target: '.cl-composer [data-place="environment"]' } } },
  { id: "tasks", title: "The background tasks", notes: "In a tab of the side panel: what runs with its count, one press that stops it all, and what finished.", config: code(["tasks"]) },
  { id: "terminal", title: "The terminal panel open", notes: "panel-terminal fills the panel spot keyed terminal; its tabs sit in the panel's header.", config: code(["terminal"]) },
  { id: "diff", title: "The changes panel open", notes: "panel-diff: main → working tree, the first file open, unified.", config: code(["diff"]) },
  { id: "browser", title: "The browser panel", notes: "The Browser plugin's panel open beside the conversation: its tab row, address line and the frame the live view fills (a placeholder here: no browser runs in the gallery).", config: { ...code(["browser"]), world: { ...code(["browser"]).world, extra: [REAL_BROWSER_PLUGIN] } } },
  {
    id: "browser-servers",
    title: "The browser panel, the session's dev servers",
    notes: "Detect dev server was pressed on the empty page: what the session serves here opens with a press; one on another environment says where it runs.",
    config: { ...code(["browser"]), world: { ...code(["browser"]).world, extra: [REAL_BROWSER_PLUGIN] }, act: { kind: "press", target: ".cl-browser__detect-button" } },
  },
  {
    id: "refused-page",
    title: "A page the app didn't give",
    notes: "One line and a button that asks for it again; the sidebar beside it works on.",
    config: { start: { route: { route: "plugins", params: {} } }, world: { refuses: "main:plugins" } },
  },
  {
    id: "refused-panel",
    title: "The side panel, a part the app didn't give",
    notes: "The same line in the panel, beside a conversation that goes on.",
    config: { start: { route: CODE_TAB, panels: ["files"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, refuses: "panel:files" } },
  },
  {
    id: "browser-did-not-load",
    title: "The browser panel, a page that didn't load",
    notes: "In the look of a tab with no page: that it didn't load, the reason in plain words, and a button that asks for the page again.",
    config: {
      start: { route: CODE_TAB, panels: ["browser"] },
      world: {
        transcripts: { "session-panels": { items: CODE_ITEMS } },
        browserTabs: [{ url: "https://docs.moss.dev/start", failed: "ERR_NAME_NOT_RESOLVED" }],
        extra: [REAL_BROWSER_PLUGIN],
      },
    },
  },
  { id: "files", title: "The files panel open", notes: "panel-files: the session's folder, read from the environment that holds it.", config: code(["files"]) },
  { id: "two-panels", title: "Two panel tabs in the one panel", notes: "The changes and the terminal as two tabs of the side panel (one panel, one tab shown at a time), the tab row naming both.", config: code(["diff", "terminal"]) },
  { id: "settings", title: "Settings", notes: "The settings window over the app: MOSS's own sections on the left, Appearance on the right.", config: { start: { route: { route: "settings", params: {} }, under: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  {
    id: "settings-waits",
    title: "Settings, while a session waits under it",
    notes: "One line in the room above the window names the one that has waited longest, its long name fading; a press leads to its question and Settings is back once it is answered.",
    config: { start: { route: { route: "settings", params: {} }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extraSessions: [
      { id: "session-long", kind: "coding", backend: "Codex", computer: "Studio", title: "Move the order history to the new store and keep the old numbers", root: "home/Studio/projects/shop", status: "prompting", startedAt: NOW - 7_200_000, updatedAt: NOW - 3_600_000, needsYou: { cards: 0, questions: 1 } },
    ] } },
  },
  {
    id: "settings-pending-card",
    title: "Settings asked for while a card waits",
    notes: "It opens over the card, which takes no press while it is covered (spec §5.5) and stands there as before once Settings is closed.",
    config: { start: { route: CODE_TAB }, opens: CARD_THEN_SETTINGS, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
  { id: "languages", title: "The language chooser", notes: "Each language in itself and in English; the current one checked.", config: { start: { route: { route: "settings", params: { section: "languages" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "approval-answered", title: "The approval answered", notes: "The card shows the answer. The composer stays clear of a status line.", config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_ANSWERED } } } } },
  {
    id: "approval",
    title: "A pending approval",
    notes: "The sealed card in the conversation, one sealed button per option; the box under it says what the session waits for.",
    config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
];

/** A running session with words in the box, in the colour of the person's shard. */
const shardScreen = (shard: ShardDesign): ScreenConfig => ({
  draft: "Now the empty room too",
  start: { route: CODE_TAB, tabs: ["session-panels"] },
  world: { transcripts: { "session-panels": { items: CODE_ITEMS, running: true } }, settings: { "appearance.shard": JSON.stringify(shard) } },
});

/** A session that shows more or less of its work than usual (its menu's Transcript, or Ctrl+O). */
const showing = (transcript: "short" | "all" | undefined): ScreenConfig => ({
  start: { route: { route: "agent", params: { session: "session-view" } }, tabs: ["session-view"] },
  world: { transcripts: { "session-view": { items: [...EDIT_ITEMS.slice(0, 5), bot(at(0, 15, 32), "Both boxes changed. Now I look at them, empty and with two lines."), ...EDIT_ITEMS.slice(5), ...MANY_EDIT_ITEMS] } }, extraSessions: [{ id: "session-view", kind: "coding", computer: "Studio", backend: "Codex", title: "The start page's box", status: "idle", startedAt: NOW - 60_000, updatedAt: NOW - 30_000, root: "home/Studio/projects/moss", branch: "main", model: "openai/gpt-6", ...(transcript === undefined ? {} : { transcript }) }] },
});

/** Read back in a long session as more of it comes: the way down counts it. */
const FRESH_ITEMS: ConversationItem[] = [...LONG_ITEMS, ...EDIT_ITEMS, ...MANY_EDIT_ITEMS];
const fresh = (running: boolean): ScreenConfig => ({
  start: showing(undefined).start,
  readBack: "Fixed, and the files tests pass.",
  world: { transcripts: { "session-view": { items: FRESH_ITEMS, running } }, comes: { session: "session-view", items: 2 }, extraSessions: showing(undefined).world!.extraSessions! },
});

const project = { id: "store", name: "Storefront" };
/** At the reference shots' window size: two laid out like them, and the card under the bar. */
/** Three levels: what an agent started, and what goes on from it. */
const NESTED = ([
  ["session-meadow", { title: "Meadow opening scene", root: "home/Studio/projects/meadow" }],
  ["session-walk", { title: "More varied, less mechanical walking and turning", parent: "session-meadow", root: "home/Studio/projects/meadow" }],
  ["session-hands", { title: "Life in her hands and fingers", parent: "session-walk", root: "home/Studio/worktrees/hands", needsYou: { cards: 1, questions: 0 } }],
  ["session-sit", { title: "Sitting on the floor (branch)", branchOf: "session-walk", root: "home/Studio/projects/meadow" }],
  ["session-light", { title: "Lighting and shadows for the characters", parent: "session-meadow", root: "home/Studio/projects/meadow", unread: true as const }],
  ["session-sound", { title: "Wind in the grass", root: "home/Studio/projects/meadow" }],
] as const).map(([id, more]) => ({ id, kind: "coding" as const, computer: "Studio", backend: "Codex", status: "idle" as const, startedAt: NOW - 60_000, updatedAt: NOW - 30_000, model: "openai/gpt-6", effort: "medium", ...more }));

/** A working day in one window: sessions under sessions, a project, a label, pull requests, every kind of mark, three open tabs and a panel of three. */
const BUSY_SESSIONS = [
  ...NESTED,
  { id: "store", project, title: "Storefront", kind: "coding" as const, backend: "Codex", computer: "Studio", root: "home/Studio/code/store", startedAt: NOW - 60_000, updatedAt: NOW, status: "idle" as const },
  { id: "store-checkout", project, title: "Checkout form", kind: "coding" as const, backend: "Claude Code", computer: "Studio", root: "home/Studio/code/store", startedAt: NOW - 50_000, updatedAt: NOW, status: "prompting" as const, startedBy: { kind: "session" as const, session: "store" } },
  { id: "session-pinned", title: "Release notes for the panels", pinned: true, kind: "coding" as const, backend: "Codex", computer: "Studio", root: "home/Studio/projects/moss", startedAt: NOW - 60_000, updatedAt: NOW - 30_000, status: "idle" as const },
];
/** The models a person signed in to two makers has: more than the menu's first list. */
const TODAY = [{ id: "openai/gpt-6", label: "GPT-6", detail: "OpenAI", signedIn: true }, ...CURRENT_MODELS].map(({ detail, ...m }) => ({ ...m, provider: detail, efforts: ["low", "medium", "high", "xhigh", "max"] }));
const busy = (more: Partial<ScreenConfig> = {}, panels: string[] = ["diff", "browser", "files"]): ScreenConfig => ({
  start: { route: CODE_TAB, tabs: ["session-panels", "session-hub", "session-docs"], panels },
  world: { transcripts: { "session-panels": { items: LONG_ITEMS, running: true } }, extraSessions: BUSY_SESSIONS, beside: { branches: "answer", sideChats: true }, models: TODAY },
  bell: [{ id: "session-hub", title: "Hub migrations", minutes: 24 }],
  ...more,
});
/** Two agents here that had conversations of their own. */
const OUTSIDE = [["Harbour drawing, second try", "projects/moss", 0.6, "claude"], ["Tide tables as a page", "code/tides", 2, "opencode"], ["Colours for the ferry map", "code/ferry", 26, "opencode"],
  ["A long title that says what the whole conversation was about and then goes on", "projects/garden-planner", 74, "claude"], ["Poster for the opening", "projects/moss", 24 * 9, "opencode"], ["Names for the lanterns", "code/lantern", 24 * 400, "claude"]] as const;
const outside = (list: () => unknown = () => ({ sessions: OUTSIDE.map(([title, folder, hours, backend], i) => ({ token: `outside-${i}`, title, folder, updatedAt: Date.now() - hours * 3_600_000, backend })) })): ScreenConfig => busy({
  opens: [".cl-sidebar__find"],
  world: { ...busy().world, beside: undefined, answers: {
    "agent.backends": () => ({ backends: [["claude", "Claude Code"], ["opencode", "OpenCode"]].map(([id, name]) => ({ id, name, outsideSessions: true, computers: [{ computer: "Studio", installed: true }] })) }),
    "agent.listOutside": list,
  } },
}, []);
/** The same with an agent that takes another folder. */
const busyAgent = (opens: string[]): ScreenConfig => busy({ opens, world: { ...busy().world, answers: { "session.offers": () => ({ joins: true, compacts: true, commands: [], waiting: [], folders: [], changesFolder: true }) } } }, []);
/** One command with a long line and a long answer, and an agent's long message: what a press opens. */
const STEP_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Are the two small branches ready?"),
  bot(at(0, 15, 2), "Their checks are green. I'm reading both in full:"),
  tool(at(0, 15, 3), { name: "Bash", about: "Read the two small branches in full", detail: "cd ~/projects/moss || exit 1;\nfor b in panel-tabs panel-names; do echo \"== ${b}\";\n  git log --no-merges --format='%h %s' \"main..${b}\"; git diff \"$(git merge-base main ${b})\" \"${b}\"; done;\ndate -u +%H:%M", computer: "Studio", output: ["== panel-tabs", "6d0250d The tabs keep their order", "32ac228 A tab's name fades at its end", "", "diff --git a/src/panel/tabs.ts b/src/panel/tabs.ts", "--- a/src/panel/tabs.ts", "+++ b/src/panel/tabs.ts", "@@ -14,6 +14,7 @@ export function tabsOf(views: readonly View[]) {", "-  return views.map((v) => v.name);", "+  return [...views].sort((a, b) => a.at - b.at).map((v) => v.name);", " }", "", "== panel-names", "cb76446 A panel is named after what it shows", "", "15:04"].join("\n") }),
  bot(at(0, 15, 4), "Both are small and right. The tabs go in first, then the names."),
];
const SEARCH_AGENT = { id: "agent-search", kind: "agent", parent: "session-panels", title: "Search on the orders page", backend: "Codex", computer: "Studio", root: "home/Studio/projects/moss", startedAt: NOW - 60_000, updatedAt: NOW, status: "prompting" } as SessionView;
const MESSAGE_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Tell me when the search is ready."),
  { kind: "agent-report", id: "long-report", at: at(0, 15, 20), folded: true, from: { kind: "agent", id: "agent-search", name: "Search on the orders page", backend: "Codex", computer: "Studio" }, text: "The search's run is finished: everything passed but one job, which ran out of time and is running again. There is one more small change to read, all five checks green.\n\n**The orders page now filters by name, number and day.**\n\n- 105 jobs green. The packages job reached its 50 minutes; the build itself was done and it stood in the last check, on a slow machine. I started that job again and changed nothing.\n- The phone's tabs and the tablet's list are green.\n- The branch joins the main one without a conflict. With the settings branch there are the two files I named before.\n- The list's own test now waits for the first row instead of a time.\n- The old filter stays until the new one is out, then it goes with its three tests.\n\nNext I look at the page with ten thousand orders." } as never,
  bot(at(0, 15, 21), "The search is ready but for one slow job, which is running again. I read the small change next."),
];
/** The README's picture of MOSS Code: a small shop's code, a slow page made fast, and what changed beside it. */
const SHOP_EDITS: FileEdit[] = [{ path: "src/orders/list.ts", added: 12, removed: 4 }, { path: "src/orders/OrdersPage.tsx", added: 14, removed: 3 }, { path: "src/orders/list.test.ts", added: 22, removed: 0, change: "added" }];
const SHOP_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "The orders page takes ages to open. Can you find out why, and fix it?"),
  tool(at(0, 15, 2), { name: "Bash", detail: "bun run measure orders", computer: "Studio", output: "orders  4.2 s" }),
  tool(at(0, 15, 3), { name: "Read", detail: "src/orders/list.ts", computer: "Studio" }),
  tool(at(0, 15, 4), { name: "Edit", detail: "src/orders/list.ts", computer: "Studio", edits: SHOP_EDITS }),
  tool(at(0, 15, 5), { name: "Bash", detail: "bun test src/orders", computer: "Studio", output: "18 pass\n0 fail" }),
  bot(at(0, 15, 6), `It loaded every order at once, with all of its items. Now it loads the newest 50, and the rest as you scroll.\n\n${openuiBlock(`root = Card([times])\ntimes = BarChart(["Before", "Without items", "First 50"], [Series("Seconds", [4.2, 1.9, 0.6])], "Seconds to open the page")`)}\n\nThe tests pass. Shall I open a pull request?`),
];
const SHOP_CHANGES: NonNullable<WorldOptions["changes"]> = [
  { path: "src/orders/list.ts", status: "modified", added: 12, removed: 4, hunks: [{ header: "@@ -4,12 +4,15 @@", lines: [
    { kind: "context", old: 4, new: 4, text: "const PAGE = 50;" }, { kind: "context", old: 5, new: 5, text: "" },
    { kind: "del", old: 6, text: "export async function list(who: Id) {" }, { kind: "add", new: 6, text: "export async function list(who: Id, after?: Id) {" },
    { kind: "context", old: 7, new: 7, text: "  const orders = await db.orders.find({" },
    { kind: "del", old: 8, text: "    where: { who }," }, { kind: "del", old: 9, text: "    with: { items: true }," },
    { kind: "add", new: 8, text: "    where: { who, before: after }," }, { kind: "add", new: 9, text: "    newestFirst: true," }, { kind: "add", new: 10, text: "    take: PAGE," },
    { kind: "context", old: 10, new: 11, text: "  });" },
    { kind: "del", old: 11, text: "  return orders;" }, { kind: "add", new: 12, text: "  return { orders, next: orders.at(-1)?.id };" }, { kind: "context", old: 12, new: 13, text: "}" },
  ] }, { header: "@@ -21,4 +22,11 @@", lines: [
    { kind: "context", old: 21, new: 22, text: "export function one(id: Id) {" }, { kind: "context", old: 22, new: 23, text: "  return db.orders.get(id);" }, { kind: "context", old: 23, new: 24, text: "}" }, { kind: "add", new: 25, text: "" },
    { kind: "add", new: 26, text: "// The items of one order, read when it is opened." }, { kind: "add", new: 27, text: "export function items(id: Id) {" }, { kind: "add", new: 28, text: "  return db.items.find({" },
    { kind: "add", new: 29, text: "    where: { order: id }," }, { kind: "add", new: 30, text: "  });" }, { kind: "add", new: 31, text: "}" }, { kind: "context", old: 24, new: 32, text: "" },
  ] }] },
  { path: "src/orders/OrdersPage.tsx", status: "modified", added: 14, removed: 3, hunks: [{ header: "@@ -11,6 +11,9 @@", lines: [
    { kind: "context", old: 11, new: 11, text: "export function OrdersPage({ who }: Props) {" },
    { kind: "del", old: 12, text: "  const orders = useOrders(who);" }, { kind: "add", new: 12, text: "  const { orders, more } = useOrders(who);" }, { kind: "add", new: 13, text: "  const end = useSeen(more);" },
    { kind: "context", old: 13, new: 14, text: "  return (" }, { kind: "context", old: 14, new: 15, text: "    <Table rows={orders}>" }, { kind: "add", new: 16, text: "      <tr ref={end} />" }, { kind: "context", old: 15, new: 17, text: "    </Table>" },
  ] }] },
  { path: "src/orders/list.test.ts", status: "added", added: 22, removed: 0, hunks: [{ header: "@@ -0,0 +1,22 @@", lines: [
    { kind: "add", new: 1, text: "test(\"the newest 50 come first\", async () => {" }, { kind: "add", new: 2, text: "  const { orders } = await list(\"sam\");" }, { kind: "add", new: 3, text: "  expect(orders).toHaveLength(50);" }, { kind: "add", new: 4, text: "});" },
  ] }] },
];
const SHOP_SESSIONS: SessionView[] = ([
  ["shop-orders", { title: "Faster orders page", root: "home/Studio/code/shop", branch: "faster-orders", changes: 3, added: 48, removed: 7 }],
  ["shop-checkout", { title: "Small screens", root: "home/Studio/code/shop", status: "prompting" as const }],
  ["shop-prices", { title: "One way to round prices", root: "home/Studio/code/shop" }],
  ["site-header", { title: "A new header", root: "home/Studio/code/website", needsYou: { cards: 1, questions: 0 } }],
  ["site-links", { title: "Broken links in the guide", root: "home/Studio/code/website" }],
  ["notes-export", { title: "Export notes as Markdown", computer: "Laptop", root: "home/Laptop/code/notes", unread: true as const }],
  ["notes-sync", { title: "Notes without a connection", computer: "Laptop", root: "home/Laptop/code/notes" }],
] as const).map(([id, more]) => ({ id, kind: "coding" as const, computer: "Studio", backend: "moss-code", status: "idle" as const, startedAt: NOW - 3_600_000, updatedAt: NOW - 60_000, model: "anthropic/claude-opus-5-6", effort: "medium", ...more }));
const README_SCREEN: ScreenConfig = {
  start: { route: { route: "agent", params: { session: "shop-orders" } }, tabs: ["shop-orders", "shop-checkout"], panels: ["files", "diff"] },
  world: {
    ownSessions: true, extraSessions: SHOP_SESSIONS, transcripts: { "shop-orders": { items: SHOP_ITEMS } }, changes: SHOP_CHANGES, models: CURRENT_MODELS.map(({ detail, ...m }) => ({ ...m, provider: detail, efforts: ["low", "medium", "high"] })),
    beside: { id: "moss-code", branches: "answer", sideChats: true }, answers: { "session.tasks": () => ({ tasks: [], running: 0, finished: 0 }), "session.servers": () => ({ servers: [] }),
      // No plan's name beside the person's: in the README it would read as one of MOSS's.
      "usage.plans": () => ({ readings: [{ source: "codex", computer: "Studio", window: "weekly", usedPercent: 43, resetsAt: NOW + 3 * 86_400_000, readAt: NOW }] }) },
  },
};
/** The website's picture of MOSS Code's start page: the same shop, every session a block, and the one a bot started. */
const SITE_SESSIONS: SessionView[] = [
  ...SHOP_SESSIONS.map((s): SessionView => (s.id === "shop-prices" ? { ...s, waiting: { tasks: 1, children: 0 } } : s)),
  { id: "s_moss", kind: "bot", bot: "moss", computer: "Studio", title: "MOSS", status: "idle", startedAt: NOW - 3_600_000, updatedAt: NOW - 60_000 },
  { id: "site-trip", kind: "agent", bot: "moss", parent: "s_moss", startedBy: { kind: "bot", bot: "moss", session: "s_moss" }, computer: "Studio", backend: "moss-code", title: "A page for the trip", root: "home/Studio/code/website", status: "prompting", startedAt: NOW - 600_000, updatedAt: NOW - 30_000, model: "anthropic/claude-opus-5-6", effort: "medium" },
];
/** Where the blocks stand, as a person who dragged them would have them: the bot and what it started, and the shop, the website and the notes in rows. */
const SITE_PLACES = Object.fromEntries(Object.entries({ "bot:moss": [38, 11], "site-trip": [300, 0], "site-header": [600, 0], "shop-orders": [0, 225], "shop-checkout": [300, 225], "shop-prices": [600, 225], "notes-export": [0, 450], "notes-sync": [300, 450], "site-links": [600, 450] }).map(([id, [x, y]]) => [id, { x, y }]));
const mark = (svg: string) => ({ mediaType: "image/svg+xml", data: btoa(svg), at: 0 });
const SITE_CANVAS: ScreenConfig = {
  start: { route: { route: "start", params: {} }, tabs: ["shop-orders", "shop-checkout"], panels: [] },
  world: {
    ...README_SCREEN.world, extraSessions: SITE_SESSIONS, transcripts: {}, changes: undefined, beside: undefined,
    bots: [{ id: "moss", name: "MOSS", model: "anthropic/claude-opus-5-6", effort: "medium", userLayer: [], state: "idle", computer: "Studio", mainSession: "s_moss", face: { shape: "tile", color: "coral", eyes: "round" } }],
    settings: { places: JSON.stringify(SITE_PLACES) },
    answers: {
      ...README_SCREEN.world!.answers, "session.list": () => ({ sessions: SITE_SESSIONS }), "session.links": () => ({ pairs: [] }),
      "agent.backends": () => ({ backends: [{ id: "moss-code", name: "MOSS's coding agent", icon: mark(markOnLight), iconDark: mark(markOnDark), computers: [{ computer: "Studio", installed: true }, { computer: "Laptop", installed: true }] }] }),
      "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }, { name: "Laptop", link: "lan", state: "online" }] }),
    },
    extra: [{ pluginId: "canvas-site", capabilities: ["sessions.read", "bots.read", "activity.read.bots", "activity.read.sessions"], entries: [{ id: "start", spot: "main", key: "start", component: "CanvasStart" }, { id: "bar", spot: "page.bar", key: "start", component: "CanvasBar" }], components: { CanvasStart, CanvasBar } as never }],
  },
};
const MODEL_PILL = ".cl-composer [data-model]", ADD = '.cl-composer button[aria-label="Add"]', DOTS = '[data-session-menu="session-panels"]';
/** The whole window at three widths, the last the smallest the app takes; and what opens over its panel. */
const WHOLE: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "whole", title: "A working day in one window", notes: "Sessions under sessions, a project, a pinned one, the bell, three open tabs, a panel of three, and the agent at work.", config: busy() },
  { id: "whole-model", title: "The model's menu in a full window", notes: "It opens over the conversation and the panel beside it, whole.", config: busy({ opens: [MODEL_PILL] }) },
  { id: "whole-session", title: "A session's menu in a full window", notes: "From the row's three dots, over the conversation.", config: busy({ opens: [DOTS] }) },
];
const WHOLE_SIZES = [...SIZES, { tag: "640", width: 640, height: 420 }] as const;

const withAct = (c: ScreenConfig, act: ScreenConfig["act"]): ScreenConfig => ({ ...c, ...(act !== undefined ? { act } : {}) });
const LOOK_TABS: ScreenConfig = { start: { route: { route: "agent", params: { session: "session-hub" } }, tabs: ["session-panels", "session-hub", "session-docs"], panels: ["browser", "files", "diff"] }, world: { transcripts: { "session-hub": { items: CODE_ITEMS } } } };
/** A card's note: in the card as it is written (what the person wrote before is there again), and where the card stood when it is over without the note. */
const LONG_NOTE = "Yes, but leave the tests alone for now: the two in the panel's folder are red on purpose until the names are settled, and I'd rather see them red than changed to fit.\n\nWhen you come to the next file, name it after this one and keep the same order of parts, so the two read alike. Don't touch the lockfile.\n\nIf the push is refused, stop there and tell me what it said. Don't force it a second time, and don't open a pull request yet: I want to read the whole change once more on my own before anyone else sees it.";
const NOTE = "Yes, but leave the tests alone";
const noted = (id: string, text: string, asks: boolean): ScreenConfig => {
  const card = asks ? APPROVAL_PENDING_CARD : `card_${id}`;
  writeNote(id, { cardId: card, at: NOW }, text);
  return {
    start: { route: { route: "agent", params: { session: id } }, tabs: [id] },
    world: {
      transcripts: { [id]: { items: asks ? APPROVAL_PENDING : APPROVAL_PENDING.filter((i) => i.kind !== "approval"), running: asks } },
      ...(asks ? { cards: [waitingCard(card, id)] } : {}),
      extraSessions: [{ id, kind: "coding", computer: "Studio", backend: "Codex", title: "Ship the branch", status: asks ? "prompting" : "idle", startedAt: NOW - 60_000, updatedAt: NOW - 30_000, root: "home/Studio/projects/moss" }],
    },
  };
};
const LONG_PERSON = "Alexandra Montgomery-Fairweather";
/** The same decision at the end of a reply and further back while the rest of the work continues. */
const inputStory = (scene: "alone" | "plan" | "later" | "back"): ScreenConfig => {
  const { start, world } = showing(undefined), session = world!.extraSessions![0]!;
  const question = "Should the index group the walks by distance or by starting point?";
  const intro = "All twelve walks now have a trail map and a printable route card.\n\n";
  const items = [
    user(at(0, 15, 20), "Prepare the walking guide for print. Check the maps and leave the index for me to decide."),
    bot(at(0, 15, 23), intro + question),
  ];
  if (scene !== "alone") {
    items.push(bot(at(0, 15, 28), "I’ll check the map labels and page breaks while the index is open."));
    for (const [i, line] of [
      "### Map checks\n\nThe old towpath and the river path meet at the mill. Their arrows now lead to the same footbridge.",
      "I moved the scale below the contour key so it stays visible when the page is folded.",
      "The hill route has two trailheads. Both now appear in the small map on the back of the card.",
      "### Route cards\n\nThe half-page cards fit in landscape. The longer directions on the marsh walk use both columns.",
      "| Walk | Distance | Time |\n| --- | ---: | ---: |\n| Mill bridge | 3.2 km | 45 min |\n| Salt marsh | 5.6 km | 1 h 25 |\n| North ridge | 9.4 km | 2 h 40 |",
      "Each route starts on a right-hand page, with its map opposite the notes for the walk.",
      "### Black and white proof\n\nThe ferry stop now has its own symbol. It was hard to tell apart from the bus stop in grey.",
      "I checked the elevation profiles against the route files. The ridge walk gains 320 metres.",
      "The return leg of the harbour loop follows the breakwater. Its dashed line prints clearly now.",
      "The station and market square labels no longer cross the street names on the town map.",
      "### Final checks\n\nThe proof has all twelve maps. The print margins leave room for the binding on both sides.",
      "- Every map has a north arrow and a scale.\n- All route numbers match the printed cards.\n- The cover and trail key are ready to print.",
    ].entries()) items.push(bot(at(0, 15, 30 + i * 4), line));
  }
  return {
    start,
    world: {
      transcripts: { [session.id]: { items, running: scene === "plan" } },
      // The running scene also has a turn_started between the two messages (world.toEvents).
      extraSessions: [{ ...session, title: "Riverside walking guide", root: "home/Studio/code/walks", inputQuestion: { seq: scene === "plan" ? 3 : 2, start: intro.length, end: intro.length + question.length } }],
      ...(scene === "plan" ? { answers: { "usage.plans": () => ({ readings: [{ source: session.backend, computer: session.computer, plan: "Pro", window: "weekly", usedPercent: 94, readAt: NOW, resetsAt: NOW + 86_400_000 }] }) } } : {}),
    },
    // Return through this conversation's button. Escape would close a different story's dialog on the shared page.
    ...(scene === "back" ? { act: { kind: "press", target: ".cl-conv-input__go", closes: ".cl-conv__jump" } } : {}),
  };
};
/** The same decision, left by the agent as its turn ended: the card over the box, and the session's row marked. */
const closingStory = (): ScreenConfig => {
  const c = inputStory("alone"), { inputQuestion: _reminder, ...session } = c.world!.extraSessions![0]!;
  return { ...c, world: { ...c.world, extraSessions: [{ ...session, needsYou: { cards: 0, questions: 1 }, closing: { id: "closing-1", recap: "All twelve walks have a trail map and a route card. The index is still empty.", ask: "Group the index by distance?", actions: ["Group by distance", "By starting point"] } }] } };
};
/** The overview beside a conversation, its sections in an order of the person's. */
const sections = (more: Partial<ScreenConfig> = {}, order?: string): ScreenConfig => { const c = code(["session"], LONG_ITEMS); return { ...c, world: { ...c.world, ...(order === undefined ? {} : { settings: { sections: order } }) }, ...more }; };
/** Commands and a task their agent gave no words for: what a list shows of them until each has its short label, and then. */
const RAW_STEPS = ["cd ~/projects/garden && bun install --frozen-lockfile && bun test src/beds --timeout 20000", "grep -rn \"wateringDays\" src --include='*.ts' | grep -v test | sort | uniq -c"];
const RAW_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Do the garden beds still pass their tests?"),
  tool(at(0, 15, 2), { callId: "raw-0", name: "Bash", command: RAW_STEPS[0], detail: RAW_STEPS[0], output: "31 pass" }),
  bot(at(0, 15, 3), "They do. Next, where the watering days are read:"),
  tool(at(0, 15, 3), { callId: "raw-1", name: "Bash", command: RAW_STEPS[1], detail: RAW_STEPS[1], output: "4 src/beds.ts" }),
  bot(at(0, 15, 4), "Only the beds read them, so the change stays in one file."),
];
const RAW_TASKS = [["raw-a", "command", "cd ~/projects/garden && bun run dev --port 5173 --host 127.0.0.1", 26], ["raw-b", "agent", "Go through every page of the garden planner and list the pictures that are larger than they are shown", 9], ["raw-c", "command", "Watch the build", 3]] as const;
const RAW_LABELS: Record<string, string> = { "call:raw-0": "Run the garden bed tests", "call:raw-1": "Find the watering days", "task:raw-a": "Start the dev server", "task:raw-b": "List oversized pictures" };
const labels = (made: boolean): ScreenConfig => { const c = code(["session"], RAW_ITEMS); return { ...c, world: { ...c.world, settings: { sections: "tasks,environment" }, answers: {
  "session.tasks": () => ({ tasks: RAW_TASKS.map(([id, kind, title, minutes]) => ({ id, kind, title, state: "running", startedAt: Date.now() - minutes * 60_000, failed: 0, canStop: true })), running: 3, finished: 0 }),
  "session.labels": (p: unknown) => ({ labels: made ? (p as { of: string[] }).of.flatMap((of) => (RAW_LABELS[of] === undefined ? [] : [{ of, label: RAW_LABELS[of] }])) : [], making: [] }),
} } }; };
/** A command that waits in the background, one the person ran from the reply, and the plan's note: with the panel shut, and with the background tasks open at that very task. */
const POSTER_LINE = 'cd "/Users/sam/projects/print shop/poster" && bun run login && bun run deliver --paper matte && poster status';
const POSTER_REPLY = `The poster is ready to print: two sides, the fold on the left and the same colours as last spring. It isn't sent yet, because only you can sign in at the print shop.\n\nPaste this into your terminal:\n\n\`\`\`bash\n${POSTER_LINE}\n\`\`\`\n\nIt opens the print shop in your browser to sign in and may ask once more before the poster is sent. After that it says when the poster will be printed.\n\nIf you'd rather only sign in, run \`bun run login\` and tell me when you're done. I'll do the rest, unless the print shop asks for a code.`;
const WAIT_COMMAND = `for i in $(seq 1 60); do p=$(curl -s https://print.example/orders/poster-24/proof | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["state"], d["sheet"]["size"])' 2>/dev/null); case "$p" in ready*) echo "proof: $p"; exit 0;; esac; sleep 15; done; echo "no proof after 15 minutes: $p"`;
const POSTER_ITEMS: ConversationItem[] = [
  user(at(0, 15, 2), "Send the poster to the print shop and tell me when its proof is there."),
  tool(at(0, 15, 2), { callId: "poster-0", name: "Bash", about: "Check the sign-in and the poster's pages", detail: "bun run check", output: "2 pages" }),
  bot(at(0, 15, 3), POSTER_REPLY),
  tool(at(0, 15, 6), { callId: "poster-1", name: "Bash", about: "Read the print shop's answer", detail: "poster status", output: "signed in" }),
  bot(at(0, 15, 6), "Your sign-in worked, but the print shop wants one more yes before it prints: press Enter in that terminal, then agree on the page. I'll watch for the proof and tell you here."),
  tool(at(0, 15, 7), { callId: "poster-2", name: "Bash", about: "Wait for the proof to appear at the print shop", detail: WAIT_COMMAND, output: "background task t-1 started" }),
  bot(at(0, 15, 7), "The check runs in the background for up to 15 minutes. There's nothing else for you to do after you agree."),
];
const POSTER_SAID = ["\u001b[1mprint\u001b[0m \u001b[35mnotice\u001b[0m Sign in on https://print.example/", "\u001b[1mprint\u001b[0m \u001b[35mnotice\u001b[0m keys that skip the second sign-in are limited for new orders and for changes to an account. How to prepare: https://print.example/help/keys-second-sign-in", "Sign in at:", "https://print.example/sign-in?next=/sign-in/cli/3f1c07aa-52d9-4e0b-8a61-7c44e0b1d2f9", "Press ENTER to open in the browser..."].join("\r\n");
const poster = (panels: string[], more: Partial<ScreenConfig> = {}, printed = ""): ScreenConfig => ({
  start: { route: { route: "agent", params: { session: "session-poster" } }, tabs: ["session-poster"], panels },
  world: {
    transcripts: { "session-poster": { items: POSTER_ITEMS } },
    terminalSays: { tab_poster: POSTER_SAID },
    extraSessions: [{
      id: "session-poster", kind: "coding", computer: "Studio", backend: "Codex", title: "How the poster gets to the print shop, and what to check first", status: "idle", startedAt: NOW - 60_000, updatedAt: NOW - 30_000, root: "home/Studio/projects/poster", branch: "main", model: "openai/gpt-6", effort: "high", level: "automatic",
      waiting: { tasks: 1, children: 0 }, terminals: [{ id: "tab_poster", title: "Send the poster", running: true, line: { seq: 4, at: POSTER_REPLY.indexOf("```") } }],
    } as SessionView],
    answers: {
      "session.tasks": () => ({ tasks: [
        { id: "t-1", kind: "command", title: "Wait for the proof to appear at the print shop", state: "running", startedAt: Date.now() - 41_000, failed: 0, canStop: true, output: true, step: "poster-2" },
        ...Array.from({ length: 12 }, (_, i) => ({ id: `d-${i}`, kind: "command", title: `Print page ${i + 1} small`, state: i % 4 === 1 ? "failed" : "done", startedAt: Date.now() - 900_000, endedAt: Date.now() - 880_000 + i, failed: 0, canStop: false, output: true })),
      ], running: 1, finished: 12 }),
      "session.taskOutput": () => ({ text: printed, cut: false, command: WAIT_COMMAND }),
      "usage.plans": () => ({ readings: [{ source: "Codex", computer: "Studio", plan: "Pro", window: "weekly", usedPercent: 94, readAt: NOW, resetsAt: NOW + 5 * 86_400_000 }] }),
    },
  },
  ...more,
});
const OWNER: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "look-live", title: "A command that waits in the background", notes: "1512 × 950. Its step says what it waits for and leads to what it prints. Under the reply's own command, the last lines of its terminal; over the box, the plan's note in one row.", config: poster([]) },
  { id: "look-live-open", title: "The same, opened from the step", notes: "1512 × 950. View live output was pressed: the background tasks beside the conversation, that task unfolded with its command and what it printed. The conversation is narrow: the plan's note in three lines, signs alone under the box.", config: poster([], { act: { kind: "press", target: ".cl-conv-tools__live" } }) },
  { id: "look-live-printed", title: "The same once it printed something", notes: "1512 × 950. What it prints stands under its command and goes on by itself.", config: poster([], { act: { kind: "press", target: ".cl-conv-tools__live" } }, "proof: drawing\nproof: drawing\nproof: colours checked\n") },
  { id: "look-input", title: "A question in a reply", notes: "The reminder stands just over the box.", config: inputStory("alone") },
  { id: "look-closing", title: "What an agent leaves as its turn ends", notes: "Over the box: where things stand, its question and two answers. The session's row says it waits.", config: closingStory() },
  { id: "look-input-plan", title: "A question and the plan", notes: "The plan row sits between the reminder and the box.", config: inputStory("plan") },
  { id: "look-input-later", title: "A question several messages back", notes: "Later work leaves the decision open.", config: inputStory("later") },
  { id: "look-input-back", title: "Back at the question", notes: "A press brings the question into view. The way back to the end is above the reminder.", config: inputStory("back") },
  { id: "owner-session", title: "Like the first reference shot: a session with its column", notes: "1512 × 950, the reference shots' window. The code side, a long session scrolled to its end under the title bar, and the session column.", config: { ...code(["session"], LONG_ITEMS), bell: [{ id: "agent-lint", title: "Lint warnings", minutes: 6 }] } },
  { id: "sections-grip", title: "The pointer on a section's heading", notes: "1512 × 950. The grip at the heading's end, which moves the section.", config: sections({ act: { kind: "hover", target: '[data-section="outputs"] .cl-session__heading' } }) },
  { id: "sections-own", title: "The sections in the person's own order", notes: "1512 × 950. The changes and the background tasks first, where it runs last.", config: sections({}, "changes,tasks,outputs,connectors,pins,agents,environment") },
  { id: "labels-plain", title: "Commands with no words of their agent's", notes: "1512 × 950. Until a label is made, and where none can be: the start of the command or of the task, and that a command ran.", config: labels(false) },
  { id: "labels-made", title: "The same with their short labels", notes: "1512 × 950. A few words for each; the whole command is in the tooltip and in the opened step.", config: labels(true) },
  { id: "owner-files", title: "Like the annotated shot: the files panel open", notes: "1512 × 950. The conversation beside the files panel, no file open; the sidebar's material and the title bar's blur are what the annotations point at.", config: code(["files"], LONG_ITEMS) },
  ...([["update", "An update to install, over the account and its plan", { state: "ready" }], ["update-waiting", "The update waits for an agent", { state: "waiting", agents: 1, bots: 0 }]] as const).map(([id, title, update]) => (
    { id: `look-${id}`, title, notes: "1512 × 950. At the foot of the sidebar: the update's row, the line, the person's name with the plan's word, and the ring of what is used of it.", config: { ...code([]), world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, answers: { "app.update": () => update } } } })),
  { id: "look-account-least", title: "A long name and a plan in the narrowest sidebar", notes: "1512 × 950. The name fades out; the plan's word and the ring stay whole.", config: { ...code([]), world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, accountName: LONG_PERSON, settings: { sidebarWidth: 200 } } } },
  { id: "look-session-icons", title: "Session icons", notes: "The app tile, the shared shard, two agent marks and a letter. Session rows have only their state.", config: {
    start: { route: CODE_TAB, tabs: ["session-panels", "session-hub", "session-docs", "session-check", "session-read"] },
    world: {
      transcripts: { "session-panels": { items: CODE_ITEMS } },
      sessionExtras: {
        "session-panels": { backend: "moss-code" },
        "session-hub": { backend: "codex" },
        "session-docs": { backend: "claude-code", status: "prompting" },
      },
      extraSessions: [
        { id: "session-check", kind: "coding", backend: "orchid", title: "Check labels", computer: "Studio", status: "failed", startedAt: NOW - 90000, updatedAt: NOW - 5000 },
        { id: "session-read", kind: "coding", backend: "codex", title: "Read notes", computer: "Studio", status: "idle", startedAt: NOW - 80000, updatedAt: NOW - 6000 },
      ],
      sessionStates: { "session-read": "done" },
      answers: { "agent.backends": () => ({ backends: [
        { id: "moss-code", name: "MOSS Code", computers: [] },
        { ...codexManifest.contributes.agentBackends[0], icon: mark(codexMark), computers: [] },
        { id: "claude-code", name: "Claude Code", icon: mark(claudeMark), computers: [] },
        { id: "orchid", name: "Orchid", computers: [] },
      ] }) },
    },
  } },
  { id: "look-tabs", title: "Three session tabs and a panel of three", notes: "1512 × 950. The open tab alone has a ground, a rim and its cross, among the sessions as in the panel's row; the others are an icon and a name.", config: LOOK_TABS },
  { id: "look-tab-cross", title: "The pointer on another session's tab", notes: "1512 × 950. The tab under the pointer shows its cross too, at the place the open one has it; no tab and no name moves.", config: withAct(LOOK_TABS, { kind: "hover", target: '.cl-tab[data-tab="session-docs"] .cl-tab__close' }) },
  { id: "look-tab-cross-panel", title: "The pointer on another tab of the panel", notes: "1512 × 950. The same in the panel's row.", config: withAct(LOOK_TABS, { kind: "hover", target: '.cl-panel-tabs .cl-tab:not([data-active]) .cl-tab__close' }) },
  { id: "look-note", title: "A note in a permission card", notes: "1512 × 950. The note over the answers, written to go with one of them.", config: noted("session-note", NOTE, true) },
  { id: "look-note-left", title: "A note that didn't go", notes: "1512 × 950. The request is over without the note: where the card stood, in its look, the words and whether to send them now.", config: noted("session-note-left", NOTE, false) },
  { id: "look-note-left-long", title: "A long note that didn't go", notes: "1512 × 950. Its words scroll in their own box; the two answers stay in sight.", config: noted("session-note-long", LONG_NOTE, false) },
  { id: "look-note-open", title: "Add note, just pressed", notes: "1512 × 950. The cursor is in the note, and the note stands where it was first drawn.", config: { ...code([]), start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] }, act: { kind: "press", target: ".cl-conv-approval__answers > .cl-answer", closes: "Escape" } } },
  { id: "look-float", title: "A page in the panel that can float", notes: "1512 × 950. The first sign at the end of the panel's row puts the page in a small window above the other apps; beside it the one that fills the area.", config: { start: { route: CODE_TAB, panels: ["diff", "browser"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, browserTabs: [{ url: "http://localhost:5173/", title: "Lantern Shop" }], extra: [REAL_BROWSER_PLUGIN] }, floating: {} } },
  { id: "look-float-empty", title: "A panel's tab with nothing to float", notes: "1512 × 950. A browser tab with no page yet: the first sign is dim.", config: { start: { route: CODE_TAB, panels: ["diff", "browser"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, browserTabs: [], extra: [REAL_BROWSER_PLUGIN] }, floating: {} } },
  { id: "look-shard-own", title: "A shard the person made in the creator", notes: "1512 × 950. Shuffled, then its shape and pieces chosen, no ready colour picked: the running marks and the send button wear the colour that came with it.", config: shardScreen({ seed: "2f9d61c4-8b07-4e5a-b3d2-9c1e70a54f83", shape: "pebble", pieces: 5 }) },
  { id: "look-shard-gold", title: "A shard in the creator's gold", notes: "1512 × 950. The same window with one of the creator's ready colours: the arrow on the light colour is dark, so it reads.", config: shardScreen({ seed: "2f9d61c4-8b07-4e5a-b3d2-9c1e70a54f83", shape: "egg", pieces: 3, seam: "#E5A72E" }) },
  { id: "look-answer", title: "The pointer on an answer", notes: "1512 × 950. Under the answer the pointer rests on: copy, read aloud and the time. They are there with the pointer or the keyboard's focus only.", config: { ...code([]), bell: [{ id: "agent-lint", title: "Lint warnings", minutes: 6 }], act: { kind: "hover", target: ".cl-conv-bot:has(.cl-conv-bot__actions) .cl-conv-bot__actions" } } },
  { id: "look-edits", title: "Files the steps changed", notes: "1512 × 950. The lines added and removed in the row of steps, two of its pictures at its end, and under it one box over the text's width: a head line and a row per file, whose bars are by one measure everywhere.", config: code([], EDIT_ITEMS) },
  { id: "look-edits-many", title: "More files than the box shows", notes: "1512 × 950. A new, a deleted and a renamed file say so; two of one name carry their folder; a long name gives way in its middle; a file whose lines couldn't be counted has no bars.", config: code([], [...EDIT_ITEMS, ...MANY_EDIT_ITEMS]) },
  { id: "look-edits-panel", title: "The changes, opened from the box", notes: "1512 × 950. View changes was pressed: the panel stands at the files these steps changed, says in its head that it shows the session's changes, with the first of them in sight. Beside it the conversation is narrow.", config: { start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: MANY_EDIT_ITEMS } }, changes: EDIT_CHANGES }, act: { kind: "press", target: ".cl-conv-edits__view" } } },
  { id: "look-edits-turn", title: "One turn's changes, opened from the box", notes: "1512 × 950. View changes was pressed in a session that keeps the lines of its edits: the panel shows what those steps changed, each file once, with the way over to the session's.", config: { start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: MANY_EDIT_ITEMS } }, changes: EDIT_CHANGES, keepsTurns: true }, act: { kind: "press", target: ".cl-conv-edits__view" } } },
  { id: "look-pins", title: "Pinned answers", notes: "1512 × 950. An answer pinned under it, and all of the session's pins in its overview. A press on one goes there.", config: { start: { ...showing(undefined).start, panels: ["session"] }, world: { ...showing(undefined).world, pins: ["Both boxes", "The box now grows", "Every word"], extraSessions: showing(undefined).world!.extraSessions!.map((s) => ({ ...s, pins: 1 })) } } },
  { id: "look-new-running", title: "A new answer below, the agent still at work", notes: "1512 × 950. Read back while the agent works: the round button has widened, counts the answers that came below and carries the running dots, with a thin rim in the person's colour.", config: fresh(true) },
  { id: "look-new-done", title: "A new answer below, the agent done", notes: "1512 × 950. The same once the work is done: the arrow, and no rim of its own.", config: fresh(false) },
  { id: "look-new-line", title: "Where what is new begins", notes: "1512 × 950. The session was seen up to its first answer: the line stands before what came after, and the button has only its arrow.", config: { ...fresh(false), readBack: "Before the panels", world: { transcripts: { "session-view": { items: FRESH_ITEMS } }, extraSessions: showing(undefined).world!.extraSessions!.map((s) => ({ ...s, seen: 6 })) } } },
  { id: "look-next", title: "Messages to write next", notes: "1512 × 950. After the answer: up to three short messages over the empty box, by the light model. A press puts one into the box and sends nothing.", config: { ...showing(undefined), world: { ...showing(undefined).world, nextMessages: ["Add a test for two lines", "Show me both boxes", "Commit and push it"] } } },
  { id: "look-question-menu", title: "The commands while a question waits", notes: "1512 × 950. The agent asked and waits; a / in the box opens the commands over the conversation, and the question stays to be answered.", config: { draft: "/", start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: [...CODE_ITEMS, QUESTION_SINGLE], running: true } } } } },
  { id: "look-short", title: "The short view", notes: "1512 × 950. Per turn one line for all its work, then the answer. A press on the line opens the turn as it is usually shown.", config: showing("short") },
  { id: "look-every-step", title: "Every step open", notes: "1512 × 950. Runs, their steps and thoughts stand open, each to be folded.", config: showing("all") },
  { id: "look-nested", title: "Sessions under sessions", notes: "1512 × 950. A session's own stand under it, each step further in: those its agent started and those that go on from it. Its arrow folds them; one mark a row, at its end.", config: { start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extraSessions: NESTED } } },
  { id: "look-account", title: "The person's menu", notes: "1512 × 950. The row at the sidebar's foot was pressed: settings, usage, the language, help, the devices and the keys.", config: { ...code([]), act: { kind: "press", target: ".cl-sidebar__account" } } },
  { id: "look-changes-files", title: "The changed files as a list", notes: "1512 × 950. The list in the changes' head was pressed: every file with its counts; a pick opens it and brings it into sight.", config: { ...code(["diff"]), act: { kind: "press", target: ".cl-panel__head-own .cl-diff-tool" } } },
  { id: "look-changes-menu", title: "A changed file's menu", notes: "1512 × 950. From its row's three dots: open it, copy its path.", config: { ...code(["diff"]), act: { kind: "press", target: ".cl-diff-file__row .cl-diff-with > button" } } },
  { id: "look-agent-terminal", title: "A terminal the agent opened", notes: "1512 × 950. Its line in the conversation was pressed: the tab beside the files came to the front. It carries the agent's name for it; the program there asks the person, who types the answer. The box keeps the focus.", config: agentTerminal(true) },
  { id: "look-agent-terminal-closed", title: "The panel closed, something of the agent's in it", notes: "1512 × 950. The panel stays closed: its button wears a small dot until the person opens it.", config: agentTerminal(false) },
  { id: "look-proposed", title: "A session the agent proposes, and one it started", notes: "1512 × 950. The proposed one waits in the conversation with its whole task and where it would work; the person starts it or sets it aside, and the agent has gone on. Over it, one an agent started: a row that opens it.", config: code([], [...CODE_ITEMS,
    { id: "began", kind: "proposal", at: at(0, 15, 33), proposal: "p1", state: "started", title: "Tests for the checkout", task: "Write the tests for the checkout.", session: "session-tests" },
    bot(at(0, 15, 34), "The tests are on their way. The checkout and the cart round prices differently, which is worth a session of its own."),
    { id: "offered", kind: "proposal", at: at(0, 15, 34), proposal: "p2", state: "open", title: "One way to round prices", task: "The checkout rounds each line, the cart rounds the sum, so the two differ by a cent now and then.\nMake both use the cart's way, in one place, and add a row for the three carts that differ today.", root: "home/Studio/work/shop", worktree: true },
    bot(at(0, 15, 35), "I go on with the discount field meanwhile.")]) },
  { id: "look-proposed-knows", title: "A session that begins with the conversation", notes: "1512 × 950. The one the agent started and the one it proposes know this whole conversation: the row and the card's foot say so.", config: code([], [...CODE_ITEMS,
    { id: "began", kind: "proposal", at: at(0, 15, 33), proposal: "p1", state: "started", title: "The price list as we agreed it", task: "Write down what was agreed.", session: "session-tests", knows: true },
    { id: "offered", kind: "proposal", at: at(0, 15, 34), proposal: "p2", state: "open", title: "Carry the decision through", task: "Take the way of rounding we settled on into the invoice and the export too.", root: "home/Studio/work/shop", knows: true }]) },
  { id: "look-panel-start", title: "The panel's start page", notes: "1512 × 950. The kinds of tab in their order: the changes, the browser, the files, the terminal, a side chat and the background tasks, then the session.", config: { start: { route: CODE_TAB, panels: ["files"], options: true }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "look-bell-card", title: "The bell while an approval card waits", notes: "1512 × 950. The bell stays in the first row with its amber dot, and nothing else moved for the card. It was pressed: its list opens over the sidebar, left of every card.", config: { start: { route: CODE_TAB, panels: [] }, world: { transcripts: { "session-panels": { items: [...LONG_ITEMS, ...APPROVAL_PENDING], running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] }, bell: [{ id: "session-hub", title: "Hub migrations", minutes: 24, side: true }, { id: "agent-lint", title: "Lint warnings", minutes: 6 }, { id: "session-panels", title: "Panel host split", minutes: 0 }], act: { kind: "press", target: ".cl-bell__button" } } },
  { id: "look-ring", title: "Moving with the keyboard", notes: "1512 × 950. After a Tab: a thin ring in the person's colour on the control the keyboard is on. A press of the mouse shows none.", config: { start: { route: CODE_TAB, tabs: ["session-panels", "session-docs"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } }, act: { kind: "tab", target: ".cl-tab--start" } } },
  { id: "look-level", title: "A session with a level of its own", notes: "1512 × 950. Its environment is at Ask before risky actions, the session at Edits allowed: the words stand in a box in the warning colour, with the cross that follows the environment again.", config: { start: { route: { route: "agent", params: { session: "session-own" } }, tabs: ["session-own"] }, world: { transcripts: { "session-own": { items: CODE_ITEMS } }, extraSessions: [{ id: "session-own", kind: "coding", computer: "Studio", backend: "Codex", title: "Orders page", status: "idle", startedAt: NOW - 60_000, updatedAt: NOW - 30_000, root: "home/Studio/projects/shop", branch: "main", model: "anthropic/claude-opus-5-5", effort: "medium", level: "accept-edits" }] } } },
  { id: "side-chat", title: "A side chat beside a session", notes: "1512 × 950. In a tab of the side panel, under its name and the way back to all of them: what was asked beside the session and the answers. Under each answer stands the one way to the main conversation, which only a press takes.", config: beside({ chat: "side-column" }) },
  { id: "side-chat-marked", title: "Words marked in a side chat", notes: "1512 × 950. Under the mark: send just these to the main conversation.", config: beside({ chat: "side-column" }, { act: { kind: "mark", target: ".cl-side .cl-conv-bot p" } }) },
  { id: "side-chat-new", title: "A side chat about an answer", notes: "1512 × 950. The side chat's button under the answer was pressed: a new tab with the answer quoted over the question, and the session's earlier side chats, closed ones too.", config: beside({}, { act: { kind: "press", target: '[data-beside="side"]' } }) },
  { id: "side-chat-answer", title: "What stands under an answer", notes: "1512 × 950. The pointer rests on the answer: copy, go on from here in a new session, read aloud, ask in a side chat, the time.", config: beside({}, { act: { kind: "hover", target: ".cl-conv-bot:has(.cl-conv-bot__actions) .cl-conv-bot__actions" } }) },
  { id: "side-chat-options", title: "The panel's list with the side chat", notes: "1512 × 950. The tab types with their keys, the side chat among them.", config: beside({ panels: [], options: true }) },
  { id: "branch-place", title: "Going on from an answer in a new session", notes: "1512 × 950. Where the new session works: in the same folder, or in a worktree of its own from the last commit.", config: beside({}, { act: { kind: "press", target: '[data-beside="branch"]' } }) },
  { id: "menu-effort", title: "The model's menu, its effort open", notes: "1512 × 950. The second menu stands beside the first: what a higher effort costs, then the levels.", config: busy({ opens: [MODEL_PILL, "=Effort"] }, []) },
  { id: "menu-models", title: "The model's menu, its other models open", notes: "1512 × 950. The older ones and the other providers'.", config: busy({ opens: [MODEL_PILL, "=More models"] }, []) },
  { id: "menu-add-level", title: "The + menu, its permissions open", notes: "1512 × 950. The five levels, what each does under its name.", config: busyAgent([ADD, "=Permission mode"]) },
  { id: "menu-add-plugins", title: "The + menu, its plugins open", notes: "1512 × 950. A field to search them, a switch on each, and the way to their page.", config: busyAgent([ADD, "=Plugins"]) },
  { id: "menu-folder", title: "The folder's menu under the box", notes: "1512 × 950.", config: busyAgent(['.cl-composer [data-place="folder"]']) },
  { id: "menu-branch", title: "The branch's menu under the box", notes: "1512 × 950.", config: busy({ opens: ['.cl-composer [data-place="branch"]'] }, []) },
  { id: "menu-session-move", title: "A session's menu, Move open", notes: "1512 × 950. The environments it can go on in.", config: busy({ opens: [DOTS, "=Move"] }, []) },
  { id: "menu-session-more", title: "A session's menu, More open", notes: "1512 × 950.", config: busy({ opens: [DOTS, "=More"] }, []) },
  { id: "menu-session-nest", title: "A session's menu, More and Nest under open", notes: "1512 × 950. The sessions it can stand under, the last used first, each with its folder; the search holds the focus.", config: busy({ opens: [DOTS, "=More", "=Nest under"] }, []) },
  { id: "session-nested", title: "A session put under another", notes: "1512 × 950. Picked in the list: it stands a step in, under the one that was picked.", config: busy({ opens: [DOTS, "=More", "=Nest under", "=Hub migrations"] }, []) },
  { id: "menu-session-top", title: "The way back", notes: "1512 × 950. One that stands under another has Move to top level beside Nest under, and its own upper one is ticked in the list.", config: busy({ opens: ['[data-session-menu="session-sit"]', "=More", "=Nest under"] }, []) },
  { id: "outside-list", title: "The sessions agents had outside MOSS", notes: "1512 × 950. Listed beside the sidebar from its one quiet row: the title, the agent, the folder and when it was last used.", config: outside() },
  { id: "outside-looking", title: "While it looks for them", notes: "1512 × 950.", config: outside(() => OPEN) },
  { id: "outside-none", title: "An agent that couldn't be asked", notes: "1512 × 950.", config: outside(() => ({ sessions: [], failed: ["opencode"] })) },
  { id: "step-open", title: "A command opened", notes: "1512 × 950. The command whole, coloured, then what it printed; each with its copy.", config: busy({ opens: [".cl-conv-tools__summary"], world: { ...busy().world, transcripts: { "session-panels": { items: STEP_ITEMS } } } }, []) },
  { id: "message-open", title: "An agent's message opened", notes: "1512 × 950. Its first lines, the rest behind Show more.", config: busy({ opens: [".cl-conv-folded__toggle"], world: { ...busy().world, extraSessions: [...BUSY_SESSIONS, SEARCH_AGENT], transcripts: { "session-panels": { items: MESSAGE_ITEMS } } } }, []) },
  { id: "look-outputs", title: "What the session made, in the panel", notes: "1512 × 950. In a tab of the side panel, opened from its + or its start page: the session's files as the library shows them, with nothing of the library's page around them.", config: busy({}, ["outputs"]) },
  { id: "look-output-open", title: "One of the session's files, shown in the panel", notes: "1512 × 950. The file takes the tab; its close button leads back to the others.", config: busy({ opens: [".cl-library__file"] }, ["outputs"]) },
  { id: "task-open", title: "A background task opened", notes: "1512 × 950. Its steps, the failed ones first, and the way to its transcript.", config: busy({ opens: [".cl-tasks__toggle"] }, ["tasks"]) },
  { id: "task-transcript", title: "A background agent's transcript in the panel", notes: "1512 × 950.", config: { ...busy({ opens: [".cl-tasks__toggle", ".cl-tasks__link"] }, ["tasks"]), world: { ...busy().world, extraSessions: [...BUSY_SESSIONS, { ...SEARCH_AGENT, id: "t1" }], transcripts: { ...busy().world?.transcripts, t1: { items: SIDE_ITEMS, running: true } } } } },
  {
    id: "card-under-bar",
    title: "A waiting card, the transcript read back to its start",
    notes: "1512 × 950. The card stands at the conversation's end; read back, it stays at the view's lower edge, whole, and the transcript scrolls under it. The gallery job scrolls this transcript and checks that the card is never under the bar and that every sealed button is what a click at its centre reaches.",
    config: { start: { route: CODE_TAB, panels: ["session"] }, world: { transcripts: { "session-panels": { items: CARD_UNDER_BAR_ITEMS, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } },
  },
];

/** F-M2's new screens: the pages the runtime adds, and what add-ons look like. */
const M2: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "settings-keys", title: "Settings: Keys and sign-ins", notes: "The connected providers first; the rest behind Add a provider and its search. A key goes into MOSS's own key dialog.", config: { start: { route: { route: "settings", params: { section: "keys" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-plugins", title: "Settings: the plugins and their states", notes: "Each plugin with its state (B's eight), why it is in it, the OKs it runs with in plain words, its logs and its switch.", config: { start: { route: { route: "settings", params: { section: "plugins" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-levels", title: "Settings: each environment's level", notes: "From the environments the core knows; a pick raises a sealed card, and Settings closes for it.", config: { start: { route: { route: "settings", params: { section: "levels" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-devices", title: "Settings: devices", notes: "The devices page manages them (R3): pair one by a code, remove one, choose the main environment; each change asks on a card.", config: { start: { route: { route: "settings", params: { section: "devices" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-device-away", title: "Settings: removing an environment that is off", notes: "The card over the Devices page, before the press: its access ends at once, its copies of the keys go when it is next online, and what to do if it is lost.", config: { start: { route: { route: "settings", params: { section: "devices" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, cards: [removalCard()] } } },
  { id: "settings-screen", title: "Settings: the screen row", notes: "The row for MOSS Screen's two macOS permissions in the Devices page, opened at it: Screen Recording is off, with Allow….", config: { start: { route: { route: "settings", params: { section: "devices", item: "screen" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "settings-device-item", title: "Settings opened at a device", notes: "How a place opens it (lane E's useOpen, a section and an item): the Laptop's row is brought into view and marked until you move on.", config: { start: { route: { route: "settings", params: { section: "devices", item: "dev_laptop" } }, under: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "plugins-installed", title: "The Plugins page: what is installed", notes: "What needs you first, then a few of your plugins and the rest behind Show all. The search, what they bring, the order and Add are in one row.", config: { start: { route: { route: "plugins", params: {} } } } },
  { id: "plugins-detail", title: "The Plugins page: one plugin opened", notes: "Its source, what its OK lets it do, its tools, settings, sign-ins and log; Remove asks on a sealed card.", config: { start: { route: { route: "plugins", params: { id: "alpha" } } } } },
  { id: "plugin-index", title: "The plugin index", notes: "Search the indexes you added: what's installed, what has a newer version, what isn't reviewed. Install asks for the plugin's OK on a sealed card.", config: { start: { route: { route: "plugins", params: { tab: "find" } } } } },
  { id: "plugin-index-for-panel", title: "The plugin index, from a panel no plugin fills", notes: "Find a plugin, from the terminal panel's placeholder: the page says what it's looking for and searches for it.", config: { start: { route: { route: "plugins", params: { spot: "panel", key: "terminal" } } } } },
  { id: "library", title: "The library", notes: "What all the sessions made, on a page of its own; the sidebar's Library button leads to it.", config: { world: { extra: [LIBRARY_EDITORS] }, start: { route: { route: "library", params: { title: "Library" } } } } },
  { id: "library-file", title: "The library, a file shown", notes: "Beside the list: the way to its session, the ways to open it, and what is in it.", config: { world: { extra: [LIBRARY_EDITORS] }, start: { route: { route: "library", params: { title: "Library", item: "o.s1.garden-plan.md" } } } } },
  { id: "archive", title: "The archive of old sessions", notes: "Readable, never a bot's history; it has its own button in the sidebar.", config: { start: { route: { route: "archive", params: {} } } } },
  { id: "archive-session", title: "An old session, read", notes: "The conversation part draws it, read only. Its approvals read as notes, since no sealed card exists for them.", config: { start: { route: { route: "archive", params: { session: "w-1" } } } } },
  { id: "agent-tab", title: "An agent's live tab", notes: "Opened from the sidebar: watch it, type to it, interrupt it, stop it. Its column and the browser are its panels.", config: { start: { route: { route: "agent", params: { session: "agent-export" } }, panels: ["session"] }, world: { transcripts: { "agent-export": { items: AGENT_ITEMS, running: true } } } } },
  {
    id: "main-unreachable",
    title: "The main environment can't be reached",
    notes: "The sidebar's banner names the main environment when its environments list shows it offline: \"Can't reach your main environment, Studio. Your bots wait for it.\" The real sidebar plugin draws it from the environments the core lists.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: {
        transcripts: { "session-panels": { items: CODE_ITEMS } },
        computers: [
          computerView("Studio", { device: "dev_studio", level: "ask-risky", link: "lan", state: "offline", isMain: true, agents: ["codex"] }),
          computerView("Laptop", { device: "dev_laptop", level: "ask", link: "self", agents: ["opencode"] }),
        ],
      },
    },
  },
  {
    id: "send-refused",
    title: "A send the engine refused, with its reason",
    notes: "Under the message, the engine's own sentence for why it wasn't sent (here: the environment the agent runs on is off), and the words stay in the box. The gallery's world refuses the send as the app hands a refusal to the composer; the composer is the real one.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, sendRefusedBecause: "Not delivered: Laptop is off" },
      pressSend: "Run the tests again on the new branch",
    },
  },
  {
    id: "choice-refused",
    title: "A choice the engine refused, with its reason",
    notes: "Under the conversation, the engine's own sentence for why the choice wasn't sent (here: the environment the agent runs on is off), and the choice can be pressed again. The gallery's world refuses the send as the app hands a refusal to the conversation; the conversation is the real one.",
    config: {
      start: { route: CODE_TAB, panels: ["session"] },
      world: { transcripts: { "session-panels": { items: CHOICE_ITEMS } }, sendRefusedBecause: "Not delivered: Laptop is off" },
      pressChoice: "Open the pull request",
    },
  },
  {
    id: "addons",
    title: "Add-ons from another plugin",
    notes: "A plugin adds without replacing: reactions under each answer (conversation.message.extra), a status bar line (status) and an app button (sidebar.app).",
    config: { start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: [TAROT] } },
  },
];

// The panels plugins add (the single-panel plugins first, then Creative, then Office, so in a narrow bar the several-panel ones are the ones in Other panels), as the real plugins list them on a coding tab: nine panels from six plugins (Office 3, Creative 2, four with one), beside the Avatar the world already has.
const OWN_PANEL_PLUGINS = [
  addedPanels("office", officeManifest, 300),
  addedPanels("creative", creativeManifest, 200),
  addedPanels("media", mediaManifest, 150),
  addedPanels("mochi-maker", mochiManifest, 100),
  addedPanels("preview", previewManifest, 100),
  addedPanels("moss/screen-view", screenViewManifest, 100),
  addedPanels("scene", sceneManifest, 100),
  addedPanels("vscode", vscodeManifest, 100),
];
const ownPanels = (start: ShellStart): ScreenConfig => ({ start: { route: CODE_TAB, ...start }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: OWN_PANEL_PLUGINS } });
/** The side panel with the plugins' panels: the options page that lists every one (with the picture each plugin gives), and four mixed tabs. */
// The Files panel at 460 px with the longest computer name the header meets: the folder's name keeps its room, the header's buttons stay
// pressable, and the computer's name gives way (it fades out, never "...").
// One long word with no spaces, like a CI runner's host name: nothing in it lets the header break the line.
const FILES_LONG_COMPUTER = "iad11-ei414-1eb75e46-93a5-4a71-8227-5b7e803e0a07-328c1d5f";
const FILES_LONG: ScreenConfig = {
  start: { route: { route: "agent", params: { session: "session-long-computer" } }, panels: ["files"] },
  world: {
    transcripts: { "session-long-computer": { items: CODE_ITEMS } },
    extraSessions: [{ id: "session-long-computer", kind: "coding", computer: FILES_LONG_COMPUTER, backend: "Codex", root: "home/Studio/projects/moss", title: "Files on a long-named environment", model: "openai/gpt-6", effort: "high", status: "idle", startedAt: NOW - 3_600_000, updatedAt: NOW - 600_000 }],
    settings: { panelWidth: 460 },
  },
};
const PANEL_BAR: { id: string; title: string; notes: string; width: number; height: number; config: ScreenConfig }[] = [
  { id: "files-long-computer-460", title: "The Files panel at 460 px, a long environment name", notes: "An environment whose name is one long word with no spaces (a CI runner's host name): the folder's name keeps at least 40 px, the title never runs past the header, and the environment's part gives way whole (never \"...\"). The gallery job reads the boxes.", width: 1440, height: 900, config: FILES_LONG },
  { id: "panel-options-1024", title: "The panel's options page, a 1024 window", notes: "The panel opened with its button and no tab yet: every panel the session can open, the stock ones and eight plugins' (Office 3, Creative 4, Media 2, four with one), each with its own picture, then the session column. No plugin has a button in the bar.", width: 1024, height: 700, config: ownPanels({ options: true }) },
  { id: "panel-options-1440", title: "The panel's options page, a wide window", notes: "The same page in a wide window.", width: 1440, height: 900, config: ownPanels({ options: true }) },
  { id: "panel-tabs-1024", title: "One panel, four mixed tabs, a 1024 window", notes: "The changes, the terminal, the files and a plugin's Sheets as tabs of one panel, Sheets in front; the shortcuts sit in the row beside the tabs, or fold into the + menu when the row is narrow.", width: 1024, height: 700, config: ownPanels({ panels: ["diff", "terminal", "files", "office#sheets"] }) },
  { id: "panel-tabs-1440", title: "One panel, four mixed tabs, a wide window", notes: "The same four tabs in a wide window.", width: 1440, height: 900, config: ownPanels({ panels: ["diff", "terminal", "files", "office#sheets"] }) },
];

// The strip of open sessions in the top bar (SessionTabs): one tab, five, so many that they narrow and scroll,
// and the start page's fixed tab selected. Each in two window sizes. The sessions are the world's own; the
// many are a screen's own (`extraSessions`), their titles of every length.
const FIVE = ["session-panels", "session-hub", "session-docs", "session-spread", "session-icons"];
const MANY_TITLES = [
  "Hub migrations", "Plugin index README", "Three-card spread", "Card icon sizes", "Lint warnings",
  "CSV export dates", "Weekly digest", "Windows gallery failure", "Panel host split", "Files filter paths",
  "Panels release notes", "Docs build", "Terminal paste", "Sheets panel", "Untitled",
];
const MANY: SessionView[] = MANY_TITLES.map((title, i): SessionView => ({
  id: `many-${i}`, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/projects/moss", title: title === "Untitled" ? "" : title,
  model: "openai/gpt-6", effort: "high", status: i % 5 === 2 ? "prompting" : "idle", startedAt: NOW - (i + 2) * 3_600_000, updatedAt: NOW - (i + 1) * 600_000,
  ...(i === 4 ? { needsYou: { cards: 1, questions: 0 } } : {}),
}));
/** Sessions whose names begin alike: two with long ends, two that differ in a number, two in Japanese, one whose letters all have feet. */
const ALIKE: SessionView[] = ["Fix sign-out redirect loop on the login page", "Fix the login page's error text", "Weekly report for the harbour 1", "Weekly report for the harbour 2", "画面の文言を直して見やすくする", "画像の向きを直して小さくする", "Jumpy gallery page, quickly typed"].map((title, i): SessionView => ({
  id: `alike-${i}`, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/projects/moss", title,
  model: "openai/gpt-6", effort: "high", status: "idle", startedAt: NOW - (i + 2) * 3_600_000, updatedAt: NOW - (i + 1) * 600_000,
}));
const alike = (n: number, front: number): ScreenConfig => tabbed(ALIKE.slice(0, n).map((s) => s.id), `alike-${front}`, { [`alike-${front}`]: { items: CODE_ITEMS } }, ALIKE);
const tabbed = (tabs: string[], session: string | undefined, transcripts: Record<string, { items: readonly ConversationItem[]; running?: boolean }>, extraSessions?: SessionView[], scrollTabs?: "middle"): ScreenConfig => ({
  ...(scrollTabs !== undefined ? { scrollTabs } : {}),
  start: { route: session !== undefined ? { route: "agent", params: { session } } : { route: "start", params: {} }, tabs },
  world: { transcripts, ...(extraSessions !== undefined ? { extraSessions } : {}) },
});
const TAB_SCREENS: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "tabs-one", title: "One session tab", notes: "The start page's fixed tab (the canvas mark, no title), then the one open session's tab, selected, with its close mark. The panel toggles at the right are as they were.", config: tabbed(["session-panels"], "session-panels", { "session-panels": { items: CODE_ITEMS } }) },
  { id: "tabs-five", title: "Five session tabs", notes: "The second one selected; the same personal shard shows five session moods (done, thinking + needs you, working, idle, asleep + failed).", config: { ...tabbed(FIVE, "session-hub", { "session-hub": { items: CODE_ITEMS }, "session-docs": { items: CODE_ITEMS, running: true } }), world: { transcripts: { "session-hub": { items: CODE_ITEMS }, "session-docs": { items: CODE_ITEMS, running: true } }, sessionStates: { "session-panels": "done", "session-hub": "thinking", "session-docs": "working", "session-spread": "idle", "session-icons": "asleep" } } } },
  { id: "tabs-alike-four", title: "Four sessions, names that begin alike", notes: "Each name fades in one place at most. The one in front reads from its beginning, and so do names whose ends are long; two that differ in a number keep the number.", config: alike(4, 0) },
  { id: "tabs-alike-seven", title: "Seven sessions, names that begin alike", notes: "The same with two in Japanese and one whose letters have feet, narrower.", config: alike(7, 2) },
  { id: "tabs-many", title: "Many session tabs, narrowed and scrolled", notes: "Fifteen tabs: each narrowed to its floor, the strip scrolled sideways so that the selected tab (the twelfth) is in view.", config: tabbed(MANY.map((m) => m.id), "many-11", { "many-11": { items: CODE_ITEMS } }, MANY) },
  { id: "tabs-many-rest", title: "Many session tabs, at rest", notes: "Fifteen tabs, the first selected, the strip not scrolled: the tabs fade into the bar before the panel icons, and not after the start tab.", config: tabbed(MANY.map((m) => m.id), "many-0", { "many-0": { items: CODE_ITEMS } }, MANY) },
  { id: "tabs-many-middle", title: "Many session tabs, scrolled to the middle", notes: "The strip scrolled to its middle: the tabs fade into the bar on both sides, after the start tab and before the panel icons.", config: tabbed(MANY.map((m) => m.id), "many-0", { "many-0": { items: CODE_ITEMS } }, MANY, "middle") },
  { id: "tabs-many-end", title: "Many session tabs, scrolled to the end", notes: "The last tab selected, so the strip is scrolled to its end: the tabs fade into the bar after the start tab only.", config: tabbed(MANY.map((m) => m.id), "many-14", { "many-14": { items: CODE_ITEMS } }, MANY) },
  { id: "session-window", title: "A session in a window of its own", notes: "The window a session gets when its tab is dragged out (or shift-clicked, or opened from its menu): the same conversation, composer and side column, its bar holding that session's tab alone (no start tab, no close mark: the window's own close closes it; its menu says Move back to the main window). The sidebar starts hidden.", config: { ...tabbed(["session-docs"], "session-docs", { "session-docs": { items: CODE_ITEMS, running: true } }), windowSession: "session-docs", start: { route: { route: "agent", params: { session: "session-docs" } }, panels: ["session"] } } },
  { id: "session-window-main", title: "The main window while a session is in a window of its own", notes: "One place at a time: the session in its own window has no tab here, and its row in the list wears a small window mark; a click on the row brings its window forward.", config: { ...tabbed(FIVE, "session-hub", { "session-hub": { items: CODE_ITEMS } }), elsewhere: ["session-docs"] } },
  { id: "tabs-canvas", title: "The start page's tab selected", notes: "The fixed first tab (the canvas mark) is the selected one; no session tab is. (The gallery's world has no canvas plugin, so the page itself is the shell's own new-session page.)", config: tabbed(FIVE, undefined, {}) },
];
// The page a session is started from (the canvas plugin's, over sample data: ../../canvas/gallery/new-session.tsx), at rest and with each menu.
const starting = (menu?: "folder" | "where" | "environment" | "model", words?: string, news?: boolean): ScreenConfig => ({
  start: { route: { route: "new", params: {} }, tabs: ["session-panels", "session-docs"] },
  // An id of its own per screen: the gallery's screens share one register of components.
  world: { extra: [{ pluginId: `canvas-${menu ?? (news ? "news" : "rest")}`, entries: [{ id: "new", spot: "main", key: "new", component: "NewSessionStart" }], components: { NewSessionStart: () => <NewSessionSample {...(news ? { news } : {})} {...(menu !== undefined ? { menu } : {})} {...(words !== undefined ? { words } : {})} /> } }] },
});
/** The page with another session's request opened from its line, as a press on "Needs permission" does. */
function WaitingSample({ props }: { props: { belowRef?: (el: HTMLElement | null) => void } }) {
  useEffect(() => {
    // Kept open: every screen of the gallery shares one document, and another page taking the focus folds it.
    const timer = setInterval(() => document.querySelector<HTMLElement>('.cl-waiting__open[aria-expanded="false"]')?.click(), 50);
    return () => clearInterval(timer);
  }, []);
  return <NewSessionSample belowRef={props.belowRef} />;
}
const NEW_SESSION: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "new-session", title: "A new session", notes: "A greeting, the person's shard on the box, room for two lines, and under it where the session works. Everything is preselected from the last start.", config: starting() },
  { id: "new-session-news", title: "A new session after an update", notes: "What's new stands at the page's end until the person has looked: it leads to the release notes.", config: starting(undefined, undefined, true) },
  { id: "new-session-folder", title: "Choosing the folder", notes: "The recent folders, then every folder of the environment, the person's repositories and the app's own dialog.", config: starting("folder") },
  { id: "new-session-where", title: "The folder itself or a worktree", notes: "Only for a folder in a repository.", config: starting("where") },
  { id: "new-session-environment", title: "Choosing the environment", notes: "This one, the paired ones (one that is off can't be chosen), and adding another.", config: starting("environment") },
  { id: "new-session-model", title: "Choosing the model", notes: "The composer's own menu, with words in the box: send wears the person's colour.", config: starting("model", "Add a search field to the orders page") },
  { id: "new-session-waiting", title: "Another session waits", notes: "A line under the row says which session waits and for what; its button opens the request there, with the same choices, and a way to the session.", config: {
    start: { route: { route: "new", params: {} }, tabs: ["session-panels", "session-docs"] },
    world: { cards: [waitingCard(WAITING_CARD, "session-docs")], extra: [{ pluginId: "canvas-waiting", entries: [{ id: "new", spot: "main", key: "new", component: "NewSessionStart" }], components: { NewSessionStart: WaitingSample } }] },
  } },
];
// Chats: the choice on the page above, and a chat in the window. (`chat-start`, `chat-start-windows`: the page's own pictures.)
const chatStart = (name: string, sample: { menu?: "folder"; chat?: boolean; isPrivate?: boolean; windows?: boolean; words?: string }): ScreenConfig => ({
  start: { route: { route: "new", params: sample.chat ? { chat: "1" } : {} }, tabs: ["session-panels"] },
  world: { extraSessions: CHATS, extra: [{ pluginId: `canvas-chat-${name}`, entries: [{ id: "new", spot: "main", key: "new", component: "NewSessionStart" }], components: { NewSessionStart: ({ props }: { props: { belowRef?: (el: HTMLElement | null) => void } }) => <NewSessionSample {...sample} belowRef={props.belowRef} /> } }] },
});
const chatSession = (id: string, title: string, more: Partial<SessionView> = {}): SessionView => ({
  id, kind: "coding", computer: "Studio", backend: "MOSS's coding agent", chat: {}, root: `home/Studio/.moss-chats/${id}`, title, model: "anthropic/claude-opus-5-5", effort: "medium", status: "idle", startedAt: NOW - 1_800_000, updatedAt: NOW - 60_000, ...more,
});
const CHATS: SessionView[] = [chatSession("chat-trip", "Costs of the trip"), chatSession("chat-new", ""), chatSession("chat-reader", "Questions about a lease", { level: "read-only" })];
const CHAT_ITEMS: ConversationItem[] = [
  user(at(0, 16, 0), "What did we spend on food? [File #1]", { attachments: [{ n: 1, kind: "file", name: "trip.csv", path: "home/Studio/.moss-chats/chat-trip/sent-1/trip.csv" }] }),
  tool(at(0, 16, 0), { name: "Read", detail: "sent-1/trip.csv", computer: "Studio", output: "day,what,amount\n1,food,42.10\n1,train,18.00\n2,food,38.50\n3,food,27.90" }),
  tool(at(0, 16, 0), { name: "Bash", detail: "awk -F, '$2 == \"food\" { s += $3 } END { print s }' sent-1/trip.csv", computer: "Studio", output: "108.5" }),
  bot(at(0, 16, 1), "**108.50** on food over the three days: 42.10, 38.50 and 27.90. That is a bit more than the 90 you had planned."),
  user(at(0, 16, 2), "And per day, for two people?"),
  bot(at(0, 16, 2), "About **18.08** each per day."),
];
const CHAT_READ_ONLY: ConversationItem[] = [
  user(at(0, 16, 0), "Can the landlord raise the rent in the first year? [File #1]", { attachments: [{ n: 1, kind: "file", name: "lease.pdf", path: "home/Studio/.moss-chats/chat-reader/sent-1/lease.pdf" }] }),
  tool(at(0, 16, 0), { name: "Read", detail: "sent-1/lease.pdf", computer: "Studio", output: "4 pages" }),
  bot(at(0, 16, 1), "Not in the first twelve months: section 4 fixes the rent until then. After that a raise needs three months' notice in writing."),
];
// A private chat is in no list: the window has it from its own tab alone.
const PRIVATE_CHATS: SessionView[] = [...CHATS, chatSession("chat-private", "A present for Sam", { private: true })];
const PRIVATE_ITEMS: ConversationItem[] = [
  user(at(0, 16, 0), "What could I give Sam for the new flat? Around 40."),
  bot(at(0, 16, 0), "Three things that fit a new flat and that sum:\n\n- A **plant** that forgives a lot, such as a rubber plant\n- A good **bread knife**\n- A **lamp** for the hall, which is often forgotten"),
];
const MANY_CHATS: SessionView[] = [...CHATS, ...["Ideas for a birthday", "Names for a boat", "A letter to the school", "Soup without onions", "Trains to the coast", "What a mortgage costs", "Words for a toast", "Packing list"].map((title, i) => chatSession(`chat-more-${i}`, title, { updatedAt: NOW - (i + 2) * 3_600_000 }))];
const CHAT_CODE: ConversationItem[] = [
  user(at(0, 16, 0), "How do I add up one column of a table?"),
  bot(at(0, 16, 0), "Do you want it as a **formula** for a spreadsheet, or as a small **program**?"),
  user(at(0, 16, 1), "A program"),
  bot(at(0, 16, 1), "Then a few lines of Python do it. They read the file and add up what stands under one heading:\n\n```python\nimport csv\n\n\ndef total(path, column):\n    with open(path) as file:\n        return sum(float(row[column]) for row in csv.DictReader(file))\n\n\nprint(total(\"trip.csv\", \"amount\"))\n```\n\nPut the name of your file and of the column in the last line."),
];
const inChat = (id: string, items: readonly ConversationItem[], chats = CHATS): ScreenConfig => ({ start: { route: { route: "agent", params: { session: id } }, tabs: [id] }, world: { transcripts: { [id]: { items } }, extraSessions: chats } });
// The last message, the third record of the pretend log, was written anew: this is the second of its two versions.
const CHAT_VERSIONS: SessionView[] = [...MANY_CHATS.map((s) => (s.id === "chat-trip" ? { ...s, chat: { version: { root: "chat-trip-first", from: "chat-trip-first", at: 3 } } } : s)), chatSession("chat-trip-first", "Costs of the trip", { startedAt: NOW - 3_600_000, updatedAt: NOW - 3_000_000 })];
const chatCode: ScreenConfig = (() => { const c = inChat("chat-trip", CHAT_CODE, CHAT_VERSIONS); return { ...c, world: { ...c.world, beside: { id: "MOSS's coding agent", branches: "answer" } } }; })();
const chatLibrary = (item?: string): ScreenConfig => ({ start: { side: "chat", route: { route: "library", params: { title: "Library", ...(item === undefined ? {} : { item }) } } }, world: { extraSessions: CHATS, answers: WITH_CHAT_FILES, extra: [LIBRARY_EDITORS] } });
const CHAT_SCREENS: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "chat-folder", title: "A folder for a chat", notes: "Under a chat's box stands Folder: one of the person's, added to the chat's own. No repositories here, and no worktree.", config: chatStart("folder", { chat: true, menu: "folder" }) },
  { id: "chat-start", title: "A chat chosen", notes: "No worktree, environment or agent to choose: a chat is with MOSS's own agent, on this environment. Under it the last three files of the library.", config: chatStart("start", { chat: true }) },
  { id: "chat-start-windows", title: "A chat chosen on Windows", notes: "One line says that chats can't run commands there yet.", config: chatStart("windows", { chat: true, windows: true }) },
  { id: "chat-private-start", title: "A private chat chosen", notes: "Private is on: one line says that it isn't saved; its question mark, what the model's provider reads.", config: chatStart("private", { chat: true, isPrivate: true, words: "What could I give Sam for the new flat?" }) },
  { id: "chat-private", title: "A private chat", notes: "The same line at its top. It has a tab and no row in the sidebar.", config: inChat("chat-private", PRIVATE_ITEMS, PRIVATE_CHATS) },
  { id: "chat-empty", title: "An empty chat", notes: "Nothing said yet. The sidebar is on the chats' side: they stand under Recent, and no coding session among them.", config: inChat("chat-new", []) },
  { id: "chat-file", title: "A chat with a sent file and a command", notes: "The file lies in the chat's folder; the command ran there without a question.", config: inChat("chat-trip", CHAT_ITEMS) },
  { id: "chat-code", title: "Code in an answer, and many chats", notes: "The block names its language. Recent shows the newest eight, the others behind Show all. The pointer rests on the last message: try again, edit, copy, and the second of its two versions.", config: { ...chatCode, act: { kind: "hover", target: ".cl-conv-user__actions:has([data-asked=again])" } } },
  { id: "chat-edit", title: "A message written anew", notes: "In its place, with Cancel and Send: the chat goes on from there, and what followed stays with the version before.", config: { ...chatCode, act: { kind: "press", target: "[data-asked=edit]", closes: ".cl-conv-user__cancel" } } },
  { id: "chat-read-only", title: "A chat at read-only", notes: "Its own level, in the row under the box.", config: inChat("chat-reader", CHAT_READ_ONLY) },
  { id: "chat-library", title: "The library from the chats' side", notes: "The sidebar stays on the chats; what a chat made stands under the chat's name.", config: chatLibrary() },
  { id: "chat-library-file", title: "The library from the chats' side, a chat's file shown", notes: "Its first way leads to the chat.", config: chatLibrary("o.chat-reader.lease-notes.md") },
];
const TAB_SIZES = [
  { tag: "1440", width: 1440, height: 900 },
  { tag: "900", width: 900, height: 700 },
] as const;
// The side panel's edge (its drag handle): at rest (no line), with the keyboard focus (a 2 px line), and with a width the person kept (here 560 px;
// the default is half of what the sidebar leaves). The files panel is open beside a coding session.
const panelEdge = (focusEdge: boolean, kept?: number): ScreenConfig => ({ ...code(["files"]), ...(kept !== undefined ? { world: { ...code(["files"]).world, settings: { panelWidth: kept } } } : {}), ...(focusEdge ? { focusEdge } : {}) });
const PANEL_EDGE: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "panel-edge-rest", title: "The panel's edge at rest", notes: "The files panel beside the conversation: as wide as the conversation, and nothing drawn on the edge (the handle is a 6 px area inside the panel's left edge).", config: panelEdge(false) },
  { id: "panel-edge-focused", title: "The panel's edge with the keyboard focus", notes: "The same window with the edge focused (Tab, or an arrow key): a 2 px line in the focus colour along the panel's edge.", config: panelEdge(true) },
  { id: "panel-edge-kept", title: "The panel at a width the person kept", notes: "The panel at the 560 px kept in the shell's panelWidth setting, the conversation taking the rest (never under 360 px). At 1024 wide the room allows 417 px, so the kept 560 is held to it (it returns at 1440).", config: panelEdge(false, 560) },
];

// The owner's list for the side panel, the tabs, the lines and the names (lane g5-panel-polish): each at 1440 and 1024, light and dark.
const LONG_NAMES = [
  "Move the panel's tabs into one row with the session tabs above",
  "Fix the files filter on Windows paths",
  "A name so long that even a hovered tab, at its widest, cannot show all of it and fades at the maximum instead",
  "Docs",
  "Release notes for the panels",
];
const LONG: SessionView[] = LONG_NAMES.map((title, i): SessionView => ({
  id: `long-${i}`, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/projects/moss", title,
  model: "openai/gpt-6", effort: "high", status: "idle", startedAt: NOW - (i + 2) * 3_600_000, updatedAt: NOW - (i + 1) * 60_000,
}));
const longTabs = (act?: ScreenConfig["act"]): ScreenConfig => ({
  ...tabbed(LONG.map((l) => l.id), "long-3", { "long-3": { items: CODE_ITEMS } }, LONG),
  ...(act !== undefined ? { act } : {}),
});
const SIDEBAR_EDGE = ".cl-sidebar-resizer";
const PANEL_EDGE_SEL = ".cl-panel-resizer";
/** The long-names screen (the room rules, docs/brand.md): a coding session whose title, computer and model are all long, with the session column
 *  open beside it so its cards are narrow. */
const LONG_COMPUTER = "Studio Mac mini in the back office";
/** The computer the long-names session runs on: another of the person's, so the cards and lines name it rather than "This computer". */
const LONG_RUNS_ON = "Laptop in the upstairs reading room";
const LONG_ROOM: SessionView = {
  id: "long-room", kind: "coding", computer: LONG_RUNS_ON, backend: "Codex", root: "home/Studio/projects/moss", title: LONG_NAMES[0]!,
  model: "openrouter/qwen/qwen3-coder-480b-a35b-instruct", effort: "extra high", status: "idle", startedAt: NOW - 3_600_000, updatedAt: NOW - 60_000,
};
/** The run's computer is the long one too ("on <computer>" in a tool line). */
const LONG_ITEMS_ROOM: readonly ConversationItem[] = JSON.parse(JSON.stringify(CODE_ITEMS).replaceAll('"Studio"', JSON.stringify(LONG_RUNS_ON)));
const longRoom = (panels: string[]): ScreenConfig => ({
  start: { route: { route: "agent", params: { session: LONG_ROOM.id } }, panels, tabs: [LONG_ROOM.id] },
  world: {
    transcripts: { [LONG_ROOM.id]: { items: LONG_ITEMS_ROOM } },
    extraSessions: [LONG_ROOM],
    computers: [
      computerView(LONG_COMPUTER, { device: "dev_studio", level: "ask-risky", link: "self", isMain: true, agents: ["codex"] }),
      computerView(LONG_RUNS_ON, { device: "dev_laptop", level: "ask-risky", link: "lan", agents: ["codex"] }),
    ],
    accountName: LONG_PERSON,
  },
});
const POLISH: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "polish-panel-closed", title: "The panel closed: the four shortcuts", notes: "Terminal, Changes, Files and Browser show in the bar only while the panel is closed.", config: code([]) },
  { id: "polish-panel-open", title: "The panel open: + alone", notes: "With the panel open the bar draws no shortcuts and the panel's row has none: its + offers every tab type.", config: code(["files"]) },
  { id: "polish-panel-full", title: "The panel filling the area", notes: "A press on the button at the right end of the panel's row: the panel takes the whole area right of the sidebar and the conversation is hidden but kept. The button now says how to go back.", config: { ...code(["files", "terminal"]), start: { route: CODE_TAB, panels: ["files", "terminal"], full: true } } },
  { id: "polish-panel-full-card", title: "The panel filling the area, a question waiting", notes: "The same panel with an approval waiting in the conversation: the split is back at once so the card shows, and the button is off until it is answered.", config: { start: { route: CODE_TAB, panels: ["files", "terminal"], full: true }, world: { transcripts: { "session-panels": { items: APPROVAL_PENDING, running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } } },
  { id: "polish-sidebar-hidden", title: "The sidebar hidden", notes: "Hidden means gone: no strip of icons, the conversation takes the whole width, and the button that brings the sidebar back sits in the bar, after the window's own buttons, with nothing under them.", config: { ...code([]), start: { route: CODE_TAB, panels: [], sidebarHidden: true } } },
  { id: "polish-sidebar-hidden-waiting", title: "The sidebar hidden, a session waiting", notes: "What the sidebar's rows would have shown (a session that needs an answer) stays visible as a small neutral dot on the button.", config: { start: { route: CODE_TAB, panels: [], sidebarHidden: true }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "other-session")] } } },
  { id: "polish-sidebar-hidden-panel", title: "The sidebar hidden, the panel open", notes: "The conversation and the panel share the whole width.", config: { ...code(["files"]), start: { route: CODE_TAB, panels: ["files"], sidebarHidden: true } } },
  { id: "polish-plus-menu", title: "+ hovered: the menu of tab types", notes: "Resting the pointer on + opens a small menu of the tab types (after a short delay, no flicker); the last item opens the picker as a tab.", config: withAct(code(["files"]), { kind: "hover", target: ".cl-panel-tabs__new", y: 0.5 }) },
  { id: "polish-picker", title: "+ pressed: the type picker as a tab", notes: "A press on + opens a New tab whose page is the picker; choosing a type puts that panel in its place.", config: { start: { route: CODE_TAB, panels: ["files", "terminal"], options: true }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } } } } },
  { id: "polish-divider-sidebar-high", title: "The sidebar's edge hovered, high", notes: "The circle with two chevrons at the pointer's height, and the whole line highlighted from the window's top to its bottom.", config: withAct(code(["files"]), { kind: "hover", target: SIDEBAR_EDGE, y: 0.22 }) },
  { id: "polish-divider-sidebar-low", title: "The sidebar's edge hovered, low", notes: "The same edge with the pointer lower: the circle follows it.", config: withAct(code(["files"]), { kind: "hover", target: SIDEBAR_EDGE, y: 0.74 }) },
  { id: "polish-divider-panel-high", title: "The panel's edge hovered, high", notes: "The conversation | panel line: the circle at the pointer's height, the line highlighted through the top bar.", config: withAct(code(["files"]), { kind: "hover", target: PANEL_EDGE_SEL, y: 0.22 }) },
  { id: "polish-divider-panel-low", title: "The panel's edge hovered, low", notes: "The same edge with the pointer lower.", config: withAct(code(["files"]), { kind: "hover", target: PANEL_EDGE_SEL, y: 0.74 }) },
  { id: "polish-divider-drag", title: "The panel's edge being dragged", notes: "Pressed and dragged 120 px right (the panel opens at its widest here): the panel is narrower, the circle and the highlight stay while the button is held.", config: withAct(code(["files"]), { kind: "drag", target: PANEL_EDGE_SEL, y: 0.5, dx: 120 }) },
  { id: "polish-sidebar-drag", title: "The sidebar's edge being dragged", notes: "Pressed and dragged 60 px right: the sidebar is wider (its width is kept like the panel's).", config: withAct(code(["files"]), { kind: "drag", target: SIDEBAR_EDGE, y: 0.5, dx: 60 }) },
  { id: "polish-tab-hover", title: "A session tab hovered with a long name", notes: "The hovered pill shows its whole name, floating over its neighbours: no other tab moves.", config: longTabs({ kind: "hover", target: '.cl-tab[data-tab="long-1"] .cl-tab__main', y: 0.5 }) },
  { id: "polish-tab-too-long", title: "A tab with a name too long even when hovered", notes: "Widened to the most a tab grows (320 px), the rest of the name fades there.", config: longTabs({ kind: "hover", target: '.cl-tab[data-tab="long-2"] .cl-tab__main', y: 0.5 }) },
  { id: "polish-names", title: "Long names in the sidebar and the tabs", notes: "Names that do not fit fade out over their last 24 px, in the tabs and in the sidebar's session list; never an ellipsis.", config: longTabs() },
  { id: "polish-compact", title: "Many panel tabs: names first, then icons", notes: "Seven tabs in a panel kept at 700 px: names take the room first and fade, never an ellipsis; only the tabs with no room left for six letters are their icon (the one in front keeps its name). In a 1024 window the panel can be 400 px at most, too little for one readable name beside six icons, so each tab is its icon.", config: { start: { route: CODE_TAB, panels: ["diff", "terminal", "files", "office#sheets", "office#documents", "office#slides", "creative#vector"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: OWN_PANEL_PLUGINS, settings: { panelWidth: 700 } } } },
  { id: "polish-compact-narrow", title: "Four panel tabs in a narrow panel", notes: "Four tabs with the panel at its narrowest (320 px): the tab in front keeps its name, faded; the rest are their icons (the name on hover).", config: { start: { route: CODE_TAB, panels: ["diff", "terminal", "files", "office#sheets"] }, world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extra: OWN_PANEL_PLUGINS, settings: { panelWidth: 320 } } } },
  { id: "polish-sidebar-default", title: "The default sidebar (323 px)", notes: "The sidebar starts at 323 px; on a Mac the first session tab and the sidebar clear the window's three buttons, and the first row has room for the bell.", config: (() => { const c = tabbed(["session-panels", "session-hub"], "session-panels", { "session-panels": { items: [...CODE_ITEMS, ...APPROVAL_PENDING], running: true } }); return { ...c, bell: [{ id: "session-panels", title: "Panel host split", minutes: 0 }], world: { ...c.world, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")] } }; })() },
  { id: "polish-long-names", title: "Long names everywhere", notes: "A long title, environment and model, with the session column open: the footer drops the effort word, then the environment's name, before the mode or the model fades; the side cards (Where it runs) wrap a name to two lines first; 'on <environment>' in a tool line drops whole before the run's words fade; the sidebar's account row keeps the person's name and fades the environment's before the gear; nothing shows an ellipsis.", config: longRoom(["session"]) },
  { id: "polish-long-names-files", title: "Long names: the files panel", notes: "The same long names with the files panel open: its header drops 'on <environment>' whole before the folder's name fades.", config: longRoom(["files"]) },
  { id: "polish-sidebar-kept", title: "The sidebar at a width the person kept", notes: "The sidebar at the 340 px kept in the shell's sidebarWidth setting.", config: { ...code([]), world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, settings: { sidebarWidth: 340 } } } },
  { id: "polish-sidebar-least", title: "The sidebar at its narrowest", notes: "Kept at 200 px, drawn at the least there is, 208: the first row keeps a clear stretch to take the window by. The arrows are gone and the switch shows the side to go to, before the bell's place.", config: { ...code([]), bell: [{ id: "session-panels", title: "Panel host split", minutes: 0 }], world: { transcripts: { "session-panels": { items: [...CODE_ITEMS, ...APPROVAL_PENDING], running: true } }, cards: [waitingCard(APPROVAL_PENDING_CARD, "session-panels")], settings: { sidebarWidth: 200 } } } },
];

// Panel tabs titled with what they show (lane g5-tab-titles): a sheet, a design and the editor (each its plugin's real panel entry and
// icon; the panels are stand-ins that say what they show with useTabTitle, as the editors do), a browser page with its site's icon and
// one with none, and the real terminal in the session's folder. The sheet is in front. Its header keeps its file line beside Save, and
// that line is the file's folder only: the tab just above already shows the name, and the name drawn again about 40 px under it, in a
// second style, read twice (the owner's ruling: the line stays; the tab's name is kept). A document's area stays light in dark mode.
const DocStub = (name: string | undefined, kind: string, folder?: string): EntryComponent => function Doc() {
  useTabTitle(name);
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 12px", borderBottom: "var(--moss-line-width) solid var(--moss-color-hairline)" }}>
        <span data-doc-head={kind} style={name !== undefined && folder !== undefined ? { opacity: 0.7 } : { fontWeight: 600 }}>{name !== undefined && folder !== undefined ? folder : name ?? kind}</span>
        <span style={{ marginLeft: "auto", opacity: 0.7 }}>Save</span>
      </div>
      <div data-doc-area={kind} style={{ flex: 1, margin: 12, background: "#ffffff", color: "#1f1f1f", borderRadius: 6, backgroundImage: "linear-gradient(#e6e6e6 1px, transparent 1px), linear-gradient(90deg, #e6e6e6 1px, transparent 1px)", backgroundSize: "88px 24px" }} />
    </div>
  );
};
const titledPanels = (pluginId: string, manifest: PanelManifest, key: string, component: EntryComponent) => {
  const e = manifest.contributes.ui.find((x) => x.spot === "panel" && x.key === key)!;
  return { pluginId, components: { Doc: component }, entries: [{ id: `panel-${key}`, key, spot: "panel", component: "Doc", pluginName: manifest.name, order: 100, fields: { title: e.title!, ...(e.icon !== undefined ? { icon: e.icon } : {}) }, when: { session: ["coding"] } }] };
};
const SITE_ICON = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHZpZXdCb3g9JzAgMCAzMiAzMic+PHJlY3Qgd2lkdGg9JzMyJyBoZWlnaHQ9JzMyJyByeD0nNycgZmlsbD0nI0U0NTcyRScvPjxwYXRoIGQ9J005IDIyVjEwaDMuMmwzLjggNi4yTDE5LjggMTBIMjN2MTJoLTN2LTYuOGwtMy40IDUuNGgtMS4yTDEyIDE1LjJWMjJ6JyBmaWxsPScjZmZmJy8+PC9zdmc+";
const TAB_TITLES: { id: string; title: string; notes: string; width: number; height: number; config: ScreenConfig }[] = [1024, 1440].map((width) => ({
  id: `tab-titles-${width}`,
  title: `Panel tabs named after what they show, a ${width} window`,
  notes: "Five tabs, each as wide as its name (at 1440 the panel fills the area, so every name shows whole; at 1024 each tab is its icon): the terminal named after its folder, a page with its site's icon, the editor with no file of its own (its panel's name), a design and a sheet named after their files with their type's icons. The sheet's header line beside Save is its folder only: the tab above already shows its name. Its document stays light in dark mode.",
  width,
  height: width === 1024 ? 700 : 900,
  config: {
    // At 1440 the panel fills the area, so the row has room and every name shows whole; at 1024 it is the column, and each tab is its icon.
    start: { route: CODE_TAB, panels: ["terminal", "vscode#vscode", "creative#design", "office#sheets"], full: width === 1440 },
    world: {
      transcripts: { "session-panels": { items: CODE_ITEMS } },
      browserTabs: [{ title: "Example Domain", url: "https://example.com/", icon: SITE_ICON }],
      extra: [
        titledPanels("office", officeManifest, "sheets", DocStub("Budget.xlsx", "Sheets", "moss / finance")),
        titledPanels("creative", creativeManifest, "design", DocStub("Spring campaign poster.design", "Design", "moss / marketing")),
        titledPanels("vscode", vscodeManifest, "vscode", DocStub(undefined, "MOSS Editor")),
        REAL_BROWSER_PLUGIN,
      ],
    },
  },
}));

// The search window (lane ctl-code-search): over the coding session, with sessions here and on an environment that is off, words said in two of
// them, settings, and actions.
const FOUND_ANSWERS: NonNullable<WorldOptions["answers"]> = {
  "session.search": ({ query }: { query: string }) => ({
    hits: [
      { session: "session-icons", at: NOW - 86_400_000, by: "person", text: "the panel cuts the icons off when the window is small" },
      { session: "session-docs", at: NOW - 3 * 86_400_000, by: "agent", text: "The README now has a paragraph on adding a panel of your own" },
    ].filter((hit) => hit.text.toLowerCase().includes(query.toLowerCase())),
    old: [], reading: false, cut: false,
  }),
  "settings.list": () => ({ computers: [{ computer: "Studio", self: true, entries: [
    { id: "coding.toolType", title: "Tool type", change: "yes", value: "normal", choices: [{ value: "normal", title: "Normal" }] },
    { id: "computer.level", title: "Studio's level", change: "confirm", value: "ask-risky", choices: [{ value: "ask-risky", title: "Ask before risky actions" }] },
  ] }] }),
};
// Two invented pictures as the library's previews are (a small JPEG), and a text's first lines.
const HARBOUR = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCACNAQwDASIAAhEBAxEB/8QAGwABAAMBAQEBAAAAAAAAAAAAAAQGBwUDAgH/xABAEAABAgQCAwwIBQMFAAAAAAAAAQIDBAUREiEGMUEUFjVRUlRzgpGjstETFSJCU2FxoTZEk7HCB4HBIyQy8PH/xAAaAQEAAwEBAQAAAAAAAAAAAAAAAwQFAgEG/8QAKBEBAAIBAgQGAwEBAAAAAAAAAAECAwQREhQxMgUTM0FRcRUhUvDR/9oADAMBAAIRAxEAPwDWQAHIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABwNLIlbh06ItMiS0CDgtFiuc70qKqonsWSyfXXnla1zyZ2/cuqxNp2h5aT6ZSlBxSsJu6J5WXaxP+MNV1Y1+9kz+l0Uz2BpfXIFTdUN3OiRXo1r2vamB7UW6Jh1Jt1WXNc81PD1BNfEg9q+Q9QTXxIPavkcebT5W40149mp6PaUyOkUNyQMUGYhoixID1S6fNF2pfK/aiXQ7RikOiT0GI2LCjw2PYqOa5r3IrVTUqLY1egRKtFpzH1ZZV73Ma6HEgKt3Iqe8ioiIv0yz1JbPqt626SgyYbU/cw6gAOkIAAPxVREVVWyJtIEaoPVypBsjdjlTM9Ki9UhsYnvLdc+I5xlazU2rby6fpdwYomOKyS2fjtW6uR3yVPInwI7I7MTclTWnEcc9pR6smWKm1bLnxkGn1V63iLTvEpMuGs13iNpdcAG4zgAoek/8AUFsLFJ0N94rX2fNK1HNsnIve/FdUtlle6Kh7ETK+AyPR3TSoUeZayZixJqTe9zokNy3ciuW6uaq53vna9luu1bmoUqqylZkGTslExw3ZKi5OY7a1ybFT/uQezWYTAAHIAAAAAAAAAAABxNJK/Fosq7c9PmZqO5l2ubCcsJi3smN3+Ezy2XRQ9iN52hNq1ZkaLKOmJ2O1iWVWQ0VMcS1smpt1p9L52KPA/qbMes3RI8i3cTka1ITH3fDzzdit7WtcstSas1Wq1GNV6tNrNTzZiNFVEbiWGqWRNiIiWT+3GpF3FNc2jfpqecUfKeMU+8NykZ+UqUskxJTEOPCX3mLey2RbLxLmmS5kTSPgGZ6viQyij1CtUKZWNIMjMx29Ix0JVbERFvZU/wApnmtlzNFmav640WmIyyU1JvRId2R4atRbq1btdqcmvP7JdDi8xNJ2+ClJrkrv8wq4AMxvBodM4KlOgZ4UM8NDpnBUp0DPCha03WWfr+2EoHNrdekaBKNjzr3XetmQ4aIr38dkumravmhl9U0yrFRqMOabMOlmQInpIEKHqh5Wz5WV9fGuSIti6y4rMtiBT9FdOoFT9DIVJfRTzvZbFsiMirs+jl4tWWWtELgHkxsiVCEr4SPRFVWLnbiOad0hRqejnK6E5G391UyMzV6W17cdFvBmiscNnPPeThLEmGrZcLVuqps4j1bTYir7URqJ8sydChMgsRjEsifch0+jvN4teNoh3lz14dqvsAGyoKJpyyuzWGVdFlYMjEeqsZDe7E9G2tjW397Jl9bIpTfUE18SD2r5GjaZfk+v/ErJTy5r1vMQ1tPgpfFFpV/1BNfEg9q+R0KHT6xTqvAjSEzAZGc9GWc52FyKqZOS2af+pmdAlUzhWU6dniQ4jUXmUttNjisr7KLNLKQ92thNmLf6iQXKrL8aXRF8vnrPYHzEiMgw3RYr2sYxFc5zlsjUTWqqX2K+gVmBp/Q49TdKemcyFZuCZe1UY9yrmmq7bXTNcteqyXswJiYAAHgAAAAAHM0j4Bmer4kOmczSPgGZ6viQ4ydkpcPqV+4UUAGW+hC4VD8Gs6CD+7SnlwqH4NZ0EH92k+Hpb6U9T3U+1PABAuBeWrUEoEr6sbLLMLCh2WZc5GImFLr7KXX7a/lZaMaHTOCpToGeFC1puss/X9tWRTdMqU/NxJqamYcWNFW73ucuf2+2w8fUE18SD2r5FgBxzF0/K41f9QTXxIPavkaBoQtcZJtgzMWWjyMJVhtVXu9KzJFREysrdllzS+uyIhXy4aI8FRenXwtJcWa17bSranBSmPeHdABbZYAAAAArGmX5Pr/xKyWbTL8n1/4lZM7P6kt3SejX/e4SqZwrKdOzxIRSVTOFZTp2eJCKvWE9+2V1q1ZkaLKOmJ2O1iWVWQ0VMcS1smpt1p9L52Mr0j0untIImC7paURERJdj1VHalu5csWaZZZW+qro+lEhJx6THmI0pAiRmI1rYj4aK5ExJkirntXtKPuKV5tB/TQ0MmaKTtMMjT6fzK8USqRaNGtN5ui/7ebSJOSa2RrVf7UJEsns32W93JNWaZ39dxSvNoP6aDcUrzaD+mhHzMfCxOjmfdpcjPylSlkmJKYhx4S+8xb2WyLZeJc0yXMkHOoklKSlNgPlpWDAdFgsWIsOGjVettttete06JZid43Zlo2nYAB65AAAOZpHwDM9XxIdM5mkfAMz1fEhxk7JS4fUr9wooAMt9CFwqH4NZ0EH92lPLhUPwazoIP7tJ8PS30p6nup9qeACBcDQ6ZwVKdAzwoZ4aHTOCpToGeFC1puss/X9sM8ABVaAXDRHgqL06+FpTy4aI8FRenXwtJ9P3qet9J3QAaDFAAAAAFY0y/J9f+JWSzaZfk+v/ABKyZ2f1Jbuk9Gv+9wlUzhWU6dniQikqmcKynTs8SEVesJ79srhpHwDM9XxIUUvWkfAMz1fEhRSfU98Keh9Ofv8A4AArrzQ6ZwVKdAzwoSiLTOCpToGeFCUatekPnL90gAOnDkb6aLz3un+Q300XnvdP8jOwT+XCnzFmib6aLz3un+RBrWkFLnKTGl4E1jiPw4UwOS9nIutU+RSQeWxRMTDqmqtW0W26JmNnLb2jGzlt7SGCryNflofl7/zCZjZy29pY5yt06No02SZMosdIUNuHA5M0VL52tsUqAJKaStYmN+qHJ4le81nhj9TumY2ctvaMbOW3tIYI+Rr8pvy9/wCYTMbOW3tLjI6S0iBIS8KJN2fDhNa5PRvWyoiIuwoQJcelrSd91fP4hfNERtEJmNnLb2jGzlt7SGCLka/Kx+Xv/MJmNnLb2lj0erdOp8g+FNTKMesVXIiMc7KyJsT5FQBJj0laW33Q5vEr5acPDDRN9NF573T/ACG+mi897p/kZ2Cfy4U+Ys0TfTRee90/yG+mi897p/kZ2B5cHMWaJvpovPe6f5DfTRee90/yM7A8uDmLLRpJVpGo7m3JMJE9HixXarbXtbWicRw8bOW3tIYK99JW9t913F4nfHSK8MJmNnLb2nvIzEGBPy8WJERGQ4rXOXXZEVFU5gOY0VYnfdJPi15jbhhdq1pBS5ykxpeBNY4j8OFMDkvZyLrVPkVXGzlt7SGDvJpa3nfdDg8Rvirw8MSmY2ctvaMbOW3tIYI+Rr8p/wAvf+YX2R0lpECQl4USbs+HCa1yejetlRERdh776aLz3un+RnYLUYoiNmdOptM77NE300XnvdP8hvpovPe6f5Gdg98uHnMWAASK4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA//2Q==";
const BARS = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCACNAQwDASIAAhEBAxEB/8QAGwABAQEBAQEBAQAAAAAAAAAAAAcEBgMFAgH/xAA0EAEAAAMFBQYFBAMBAAAAAAAAAQQFAgMRNbISFRZz0RMUVXSjpAYxVmXiIVFUZDJBYYH/xAAZAQEAAwEBAAAAAAAAAAAAAAAAAQIDBAX/xAAbEQEBAAMBAQEAAAAAAAAAAAAAAQIRMQNBEv/aAAwDAQACEQMRAD8AswAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOW40+3+t+KLZEyW8dSOW40+3+t+L1lfi7vM3c3HcdntbyzY2u1xwxjhj8kfqJ/NdIAsqAAOZ4x/oet+LpkzZ52zjfywmW9um4x/oet+L1lvivvE1c3HctntbdmxtdrjhjHD9nKNVMzSU59jVBSZ1rfLDXFCAbuMAAAAAAAAAAAAAAAAByvG3271vxRbodUOV42+3et+L1lfi/vM3cy/cdntbyzY2u2xwxjhj/ibidOlS5UUuVzXwGql5tJ8+xqgytVLzaT59jVBSNKo4DZzgACZqYmbL0+Onw+jVTM0lOfY1QZWqmZpKc+xqgznXReKEA6XnAAAAAAAAAPkcU0X+b6VvoG31x8jimi/wA30rfR+7n4kpF/fWLm7m9q3eWoWbMOztwxjH9If6Ebj6gAkAAStVErVyWg10rN5Pn2NUGRrpWbyfPsaoKJUlLlRS5bNOA1UvNpPn2NUGVqpebSfPsaoKRpVHcxxl/Q9b8XTpivlbOKeeMu9un4y/oet+L1lfizvM3c3HcdntbdmxtdrjhjHD9nJtVMzWU59jVBT9VpfPHSiJmpiZp9Ph4fRqpmaSnPsaoMrVTM0lOfY1QZzrovFCAdLzgAAAAAAABJVaSVFUzGuk5xJeYu9UGRrpOcSXmLvVBCkU98niijfzPSt9H1koTa1UHiijfzPSt9H7uviOk399Yubub2rd5ahZsw7O1DGMf0h/pO2ulZxJeYu9UEbNqYlaqJWZLwa6Vm8nz7GqDI10rN5Pn2NUFEqSlyopctmnAaqXm0nz7GqDK1UvNpPn2NUFI0qjpipyYrZq+X0aqZmspz7GqDK1UzNZTn2NUGcbXiiJmpiZr+nxTw+jVTM0lOfY1QZWqmZpKc+xqgznXReKEA6XnAAAADkePPtvr/AIuuSMZ55Wcddx59t9f8XrKfGnep24lt37HbXlmxtdtjhjHDH/FxjXSM5kfMXeqAzmeW1RSVWklRWuY10nOJLzF3qgyNdJziS8xd6oIUinpQq6UFa0a6VnEl5i71QZGulZxJeYu9UEIUxK1UStOTSDXSs3k+fY1QZGulZvJ8+xqgolSUuVFLls04DVS82k+fY1QZWql5tJ8+xqgpGlUdMVOTFbNXy+jVTM1lOfY1QZWqmZrKc+xqgzja8URM1MTNf0+KeH0aqZmkpz7GqDK1UzNJTn2NUGc66LxQgHS84AAAASNXEjGPr8GukZzI+Yu9UGRrpGcyPmLvVAZTqopKrSSorozGuk5xJeYu9UGRrpOcSXmLvVBCkU9KFXSgrWjXSs4kvMXeqDI10rOJLzF3qghCmJWqiVpyaQa6Vm8nz7GqDI10rN5Pn2NUFEqSlyopctmnAaqXm0nz7GqDK1UvNpPn2NUFI0qjpipyYrZq+X0aqZmspz7GqDK1UzNZTn2NUGcbXiiJmpiZr+nxTw+jVTM0lOfY1QZWqmZpKc+xqgznXReKEA6XnAAAACRqDvSv/TXvrvo5Hhiv+G+vd9Rnnjbx8xrpGcyPmLvVBo4Yr/hvr3fV6ynw/X5WduJndW32N5Zt7PeLuGOEccPmM5hltREld/vSv/TXvrvo5Lhmv+Gevd9UVtlLXzWuk5xJeYu9UHvwzX/DPXu+r1lKDX5WcuJjdW12V5Zt7PeLuGOEccPmKfmqGlDvN6V/6a99d9HJ8OV/wz17vqVpXz2ulZxJeYu9UHrw5X/DPXu+r2lKHX5WcuZjdO12V5Zt7PeLuGOEccPmjQoKVu53pX/pr3130crw9X/C/cXfUs2tGBrpWbyfPsaoPTh6v+F+4u+r1laJX5abuZjdO12V5Zt7PeLuGOEccPmjVTtQEudtvSv/AE17676OW4fr/hXuLvqnKWpxsnWJqpebSfPsaoP3w/X/AAr3F31esrRq/LTdzf7o2uyvLNvZ7zdwxwjjh81PzV/1Hfpi7Pelf+mvfXfRzG4a/wCFe4u+q2Ut4jzyk3tjaqZmspz7GqD9bhr/AIV7i76vWVpFflpu5v8AdG12Vuzb2e83cMcI4/up+a0vpjp3qZux3pX/AKa99d9HM7jr/hPuLvqtnLeK+Wcx3tkaqZmkpz7GqD+7jr/hPuLvq9Zak1+Xmrm/3Ptdlbs29nvN3DHCOP7qTCtb64a67wfE3pX/AKa99d9GqnztTmb+1YnaR3O7hZxhed5s3mMcYfphD/39f+N3G+iAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/2Q==";
const FOUND_FILES = ["harbour-drawing.png", "visitors.xlsx", "opening-notes.md", "harbour-at-dusk.png", "visitors-by-week.png", "tide-tables.csv", "poster.svg"].map((name, i) => ({
  id: `file-${i}`, name, kind: "file", at: NOW - i * 5 * 3_600_000 - 1_000, session: "session-docs", title: "Plugin index README", computer: "Studio",
}));
const WITH_FILES: WorldOptions = {
  answers: {
    ...FOUND_ANSWERS,
    "library.list": () => ({ items: FOUND_FILES, more: false, asking: false }),
    "library.preview": ({ id }: { id: string }) => { const n = Number(id.slice(5)); return n === 2 || n === 5 ? { text: "# The opening\n\nDoors at six. The harbour drawing hangs left of the door, the tide tables beside it.\n\n- lamps\n- chairs for forty\n- the long table" } : n === 6 ? {} : { picture: n === 1 || n === 4 ? BARS : HARBOUR }; },
  },
  extra: [{ pluginId: "library-sample", entries: [{ id: "library", spot: "main", key: "library", component: "Page" }], components: { Page: () => null } }],
};
const ComposeSample: EntryComponent = ({ props }) => <NewSessionSample compose={props.compose as { words: string; onWords: (words: string) => void }} />;
/** The page a new session is started from: with it the search offers Compose. */
const WITH_NEW: NonNullable<WorldOptions["extra"]>[number] = { pluginId: "compose-sample", entries: [{ id: "new", spot: "main", key: "new", component: "Compose" }], components: { Compose: ComposeSample } };
const FOUND_SESSIONS: SessionView[] = ["Panel tabs in one row", "Lantern colours", "Old panel notes"].map((title, i): SessionView => ({
  id: `found-${i}`, kind: "coding", computer: "Studio", backend: "Codex", root: "home/Studio/code/lantern", title, status: "idle", startedAt: NOW - (i + 2) * 86_400_000, updatedAt: NOW - (i * 4 + 1) * 86_400_000,
  ...(i === 2 ? { archived: true } : {}),
}));
const searchOver = (start: Partial<ShellStart>, world: WorldOptions = {}): ScreenConfig => ({
  start: { route: CODE_TAB, panels: [], places: [{ route: "start", params: {} }, CODE_TAB], search: true, ...start },
  world: { transcripts: { "session-panels": { items: CODE_ITEMS } }, extraSessions: FOUND_SESSIONS, answers: FOUND_ANSWERS, ...world, extra: [WITH_NEW, ...(world.extra ?? [])] },
});
const LAPTOP_OFF = [
  computerView("Studio", { device: "dev_studio", level: "ask-risky", link: "self", isMain: true, agents: ["codex"] }),
  computerView("Laptop", { device: "dev_laptop", level: "ask", link: "lan", state: "offline", agents: ["opencode"] } as never),
];
const SEARCH: { id: string; title: string; notes: string; width?: number; height?: number; config: ScreenConfig }[] = [
  { id: "search", title: "Search, nothing typed", notes: "The latest sessions and what is done most. Back and forward stand after the sidebar's button; forward is grey, there is nowhere to go.", config: searchOver({}) },
  { id: "search-found", title: "Search: panel", notes: "Sessions by their titles and by what was said in them, an archived one, settings, actions: one list, the kind with the best find first.", config: { ...searchOver({}), find: "panel" } },
  { id: "search-off", title: "Search: sessions of an environment that is off", notes: "They are found like the others, and their rows say it.", config: { ...searchOver({ search: "session" }, { computers: LAPTOP_OFF }), find: "laptop" } },
  { id: "search-none", title: "Search: nothing in one kind", notes: "One press searches everything.", config: { ...searchOver({ search: "project" }), find: "panel" } },
  { id: "search-card", title: "Search while a card waits", notes: "The search stands in the free part above or below the card and lies over none of it, which stays as clear as it was and can be answered; the session's row says it needs you.", config: searchOver({}, { transcripts: { "session-panels": { items: APPROVAL_PENDING.map((i) => (i.kind === "approval" ? { ...i, cardId: SEARCH_CARD } : i)), running: true } }, cards: [waitingCard(SEARCH_CARD, "session-panels")] }) },
  { id: "search-row", title: "Search: a row's own actions", notes: "Its dots, or their keys.", config: { ...searchOver({}), act: { kind: "press", target: ".cl-search__dots" } } },
  { id: "search-filters", title: "Search: what to narrow by", notes: "A slash in the empty field: what waits, runs or was put away, the environments, the projects.", config: { ...searchOver({}), find: "/" } },
  { id: "search-beside", title: "Search: the marked file's picture", notes: "Files stand among the latest sessions; the marked one's picture beside the window, level with its row.", width: 1512, height: 950, config: searchOver({}, WITH_FILES) },
  { id: "search-files", title: "Search: files", notes: "Pictures side by side, from the library's own previews; a text shows its first lines.", config: searchOver({ search: "file" }, WITH_FILES) },
  { id: "search-compose", title: "Search: a message instead", notes: "Tab turns the window into the box a new session starts from; it says where it starts, and Tab goes back.", config: searchOver({ composing: true }) },
  { id: "search-narrow", title: "Search in a narrow window", notes: "The window's width less a margin; the words fade at their row's end.", width: 640, height: 640, config: { ...searchOver({ sidebarHidden: true }), find: "panel" } },
  { id: "places-hidden", title: "Back and forward with the sidebar hidden", notes: "The two buttons stand in the bar, after the one that shows the sidebar.", width: 900, height: 600, config: { ...searchOver({ sidebarHidden: true }), start: { route: CODE_TAB, panels: [], sidebarHidden: true, places: [{ route: "start", params: {} }, CODE_TAB] } } },
];
const projectSessions = ["Storefront", "Checkout", "Inventory", "Design"].map((title, i): SessionView => ({
  id: i ? `store-${i}` : project.id, project, title, kind: "coding", backend: i === 1 ? "Claude Code" : "Codex",
  computer: "Studio", root: "home/Studio/code/store", startedAt: NOW - 60000 + i, updatedAt: NOW,
  status: i === 1 || i === 2 ? "prompting" : "idle", ...(i === 2 ? { needsYou: { cards: 1, questions: 0 } } : {}),
  ...(i ? { startedBy: { kind: "session", session: project.id } } : {}),
}));
/** A project's own page, and the Projects page (the canvas plugin's, over sample data: ../../canvas/gallery/projects.tsx). */
const inProject = (panels: string[] | undefined, more: Partial<NonNullable<ScreenConfig["world"]>> = {}): ScreenConfig => ({
  start: { route: { route: "agent", params: { session: project.id } }, ...(panels === undefined ? {} : { panels }) },
  world: { extraSessions: projectSessions, projects: SAMPLE_PROJECTS, transcripts: {
    store: { items: [user(at(0, 15, 2), "Prepare the new checkout and check inventory sync."),
      ...projectSessions.slice(1).map((s) => tool(at(0, 15, 2), { name: "ProjectCreate", started: { title: s.title!, session: s.id } })), bot(at(0, 15, 3), "Design finished the order summary. Checkout is updating the form. Inventory needs your approval to run the sync check.")] },
    "store-1": { items: [user(at(0, 15, 2), "Update the checkout form")] },
    "store-2": { items: [user(at(0, 15, 2), "Check inventory sync")] },
    "store-3": { items: [bot(at(0, 15, 3), "Order summary ready")] },
  }, ...more },
});
const telling = (now: NonNullable<ShellStart["telling"]>): ScreenConfig => { const at = inProject(undefined); return { ...at, start: { ...at.start, telling: now } }; };
const MOVE_MENU = ['[data-session-menu="session-docs"]', '[data-menu-item="move"]'] as const;
const projectsPage = (is: ProjectsAt): ScreenConfig => ({
  start: { route: { route: "projects", params: {} }, tabs: ["session-panels", "session-docs"] },
  world: { projects: SAMPLE_PROJECTS, extra: [{ pluginId: `canvas-projects-${is}`, entries: [{ id: "projects", spot: "main", key: "projects", component: "ProjectsStart" }], components: { ProjectsStart: () => <ProjectsSample at={is} /> } }] },
});
const routinesPage = (is: RoutinesAt): ScreenConfig => ({
  start: { route: { route: "routines", params: {} }, tabs: ["session-panels", "session-docs"] },
  world: { routines: SAMPLE_ROUTINES, extraSessions: routineRuns, extra: [{ pluginId: `canvas-routines-${is}`, entries: [{ id: "routines", spot: "main", key: "routines", component: "RoutinesStart" }], components: { RoutinesStart: () => <RoutinesSample at={is} /> } }] },
});
/** The runs of two routines, as sessions: only the one that waits comes forward in the sidebar. */
const routineRuns = ([["r_packages1", 0, true], ["r_packages1", 1, false], ["r_packages1", 2, false], ["r_flaky0001", 0, false], ["r_flaky0001", 1, false]] as const).map(([routine, ago, waits]): SessionView => ({
  id: waits ? "agent_now" : `run-${routine}-${ago}`, kind: "coding", backend: "Codex", computer: "Studio", root: "home/Studio/code/web-app", title: SAMPLE_ROUTINES.find((r) => r.id === routine)!.name, startedBy: { kind: "routine", routine },
  startedAt: NOW - ago * 86_400_000 - 100 * 60_000, updatedAt: NOW, status: waits ? "prompting" : "stopped", ...(waits ? { needsYou: { cards: 1, questions: 0 } } : {}),
}));
const PROJECT: { id: string; title: string; notes: string; subject: string[]; config: ScreenConfig }[] = [
  { id: "project", title: "Inside a project", notes: "The project in the bar with its menu and tools; in the main conversation the sessions where they were started; beside it all of them with search and filter.", subject: [".cl-project-tools", ".cl-members__row", ".cl-conv-started__row"], config: inProject(undefined) },
  { id: "project-context", title: "What the person said about it", notes: "The goal, the folders with their environments, and the instructions.", subject: [".cl-members--about"], config: inProject(["members", "project"]) },
  { id: "project-begin", title: "A project just made", notes: "Nothing said yet: the welcome, and what it could hand over first.", subject: [".cl-opening__card", ".cl-members__none"], config: inProject(undefined, {
    extraSessions: projectSessions.slice(0, 1), transcripts: { store: { items: [] } }, suggestions: [
      { title: "Look at the checkout", text: "Have a session read the checkout and list the steps a buyer takes on a phone, with what makes each one slow." },
      { title: "Write the missing tests", text: "Hand the payment form to a session that writes tests for what it does today, before anything changes." },
      { title: "Compare three layouts", text: "Start three sessions, each drawing one layout of the order summary, and tell me how they differ." },
    ] }) },
  { id: "project-move", title: "A session on its way into a project", notes: "From the row's own menu: the other environments it can move to, and the projects it can go into.", subject: ['.cl-menu[data-second] [data-menu-item^="project:"]'], config: { ...code([]), world: { ...code([]).world, projects: SAMPLE_PROJECTS }, opens: MOVE_MENU } },
  { id: "project-tell", title: "A word to every session", notes: "One message for all of the project's sessions, over the whole window.", subject: [".cl-tell__text"], config: telling(true) },
  { id: "project-told", title: "A word that didn't reach one of them", notes: "How many got it, and the one whose environment is off.", subject: [".cl-tell__missed"], config: telling({ told: 2, missed: [{ session: "store-3", title: "Design", environment: "Laptop", why: "off" }] }) },
  { id: "projects", title: "The Projects page", notes: "Pinned ones first; each card says how the project stands, what needs the person, and where it runs.", subject: [".cv-projects__card[data-needs-you]", ".cv-projects__card[data-off]"], config: projectsPage("page") },
  { id: "projects-menu", title: "A project's menu", notes: "Edit and pin.", subject: [".cv-start__menu"], config: projectsPage("menu") },
  { id: "projects-none", title: "No project yet", notes: "What a project is, the button that makes one, and an example.", subject: [".cv-intro__example"], config: projectsPage("none") },
  { id: "projects-new", title: "A new project", notes: "Its name with icon and colour, its goal, its folders on any environment, and the main agent.", subject: [".cv-project"], config: projectsPage("new") },
  { id: "routines", title: "The Routines page", notes: "The person's coding routines on every environment, with what comes next and how the last run went. In the sidebar the runs are folded under their routine, and the one that waits comes forward.", subject: [".cv-routine[data-needs-you]", ".cv-routine[data-off]"], config: routinesPage("page") },
  { id: "routines-runs", title: "A routine's runs", notes: "The newest first; each opens its session.", subject: [".cv-routine__run"], config: routinesPage("runs") },
  { id: "routines-menu", title: "A routine's menu", notes: "Run now, pause, edit and delete.", subject: [".cv-start__menu"], config: routinesPage("menu") },
  { id: "routines-none", title: "No routine yet", notes: "What a routine is, and the button that makes one.", subject: [".cv-projects__none"], config: routinesPage("none") },
  { id: "routines-new", title: "A new routine", notes: "Its name, what it should do, when, the folder on any environment, and the agent.", subject: [".cv-project"], config: routinesPage("new") },
  { id: "routines-edit", title: "A routine changed", notes: "The same; it stays on its environment.", subject: [".cv-routine__when"], config: routinesPage("edit") },
  { id: "projects-edit", title: "A project changed", notes: "The same, with the icons and colours open. The main folder and agent stay as they were.", subject: [".cv-project__looks"], config: projectsPage("edit") },
];
/** The small window while an agent works with the person's screen: the end of a conversation as it runs, and one with a draft in the box. */
const SCREEN_STEP = (minute: number, title: string, status: "succeeded" | "running" = "succeeded") => tool(at(0, 16, minute), { name: "mcp__opensky__js", detail: title, computer: "Studio", status });
const SCREEN_WORK: ConversationItem[] = [
  user(at(0, 16, 24), "Lay out the invitation in Keynote like the old one, then export it as a PDF."),
  bot(at(0, 16, 24), "The old one has the date in large type over the harbour picture, with the three lines of text below it. I'll build the new slide the same way."),
  SCREEN_STEP(25, "open Keynote and the old invitation"),
  SCREEN_STEP(25, "put the harbour picture on the slide"),
  SCREEN_STEP(26, "set the date in the title"),
  bot(at(0, 16, 29), "The picture and the date are in place. Now the three lines: Keynote only lets me drag the text box, so I'm using your mouse for a moment."),
  SCREEN_STEP(29, "drag the text box under the date", "running"),
];
const SMALL: { id: string; title: string; notes: string; config: ScreenConfig }[] = [
  { id: "small-window", title: "The small window while an agent works with the screen", notes: "One line at the top (the name, Stop, the way back to its size), the conversation as it runs, and the box. No sidebar and no side panel.", config: { small: true, start: { route: CODE_TAB, panels: [] }, world: { sessionExtras: { "session-panels": { title: "Harbour invitation" } }, transcripts: { "session-panels": { items: SCREEN_WORK, running: true } } } } },
  { id: "small-window-draft", title: "The small window with words in its box", notes: "Send takes the box's own Stop's place, and Stop stays at the top.", config: { small: true, draft: "Leave a little more room above the date", start: { route: CODE_TAB, panels: [] }, world: { sessionExtras: { "session-panels": { title: "Harbour invitation" } }, transcripts: { "session-panels": { items: SCREEN_WORK, running: true } } } } },
];

/** Drawn alone (`?story=screen/readme`, `?story=screen/site-canvas`, `readme.mjs`), and in none of the gallery's lists or parts. */
export const siteStory: Story = { id: "screen/site-canvas", title: "The website's picture of the start page (1280 × 800)", notes: "Every session a block: services/site/public/pictures holds it, light and dark.", width: 1280, height: 800, desktop: true, subject: [".cl-sidebar", ".cv-barline"], render: () => <Screen config={SITE_CANVAS} /> };
export const readmeStory: Story = { id: "screen/readme", title: "The README's picture (1280 × 800)", notes: "A session with its sidebar, an answer with a chart, and the changes beside it: assets/readme/ holds it, light and dark.", width: 1280, height: 800, desktop: true, subject: [".cl-sidebar", ".cl-diff"], render: () => <Screen config={README_SCREEN} /> };

export const screenStories: Story[] = [
  ...PROJECT.map((x) => ({ id: `screen/${x.id}`, title: x.title, notes: x.notes, width: 1440, height: 900, desktop: true, subject: x.subject, render: () => <Screen config={x.config} /> })),
  ...TAB_TITLES.map((s) => ({ id: `screen/${s.id}`, title: `${s.title} (${s.width} × ${s.height})`, notes: s.notes, width: s.width, height: s.height, desktop: true, subject: [".cl-window__panel .cl-panel-tabs [role=tab]", '.cl-window__panel [data-doc-area="Sheets"]'], render: () => <Screen config={s.config} /> })),
  ...POLISH.flatMap((s) =>
    SIZES.map((size) => ({
      id: `screen/${s.id}-${size.tag}`,
      title: `${s.title} (${size.width} × ${size.height})`,
      notes: s.notes,
      width: size.width,
      height: size.height,
      desktop: true,
      subject: subjectOf(s.id),
      render: () => <Screen config={(s.config)} />,
    })),
  ),
  // The person's own browser as an app: one card for it, the choices when it can't be used, and the line when they are using it themselves.
  ...([
    ["chrome-card", "One card for the person's own browser", CHROME_ASKS, CHROME_CARD],
    ["chrome-refused", "The person refused it: MOSS's browser is a button", CHROME_REFUSED, CHROME_REFUSED_CARD],
    ["chrome-permissions", "macOS's permissions are missing: the way to them, and MOSS's browser", CHROME_PERMISSIONS, CHROME_PERMISSIONS_CARD],
    ["chrome-connect", "Connecting it is offered: OpenSky's logo", CHROME_CONNECT, CHROME_CONNECT_CARD],
    ["chrome-add", "Its extension is still to be added", CHROME_ADD, CHROME_ADD_CARD],
    ["chrome-in-use", "The person is using it: one line, and it goes on when they stop", CHROME_IN_USE, undefined],
  ] as const).map(([id, title, items, waits]) => ({
    id: `screen/${id}-1024`, title: `${title} (1024 × 700)`, notes: "A coding agent; a bot's card is the same.", width: 1024, height: 700, desktop: true, subject: subjectOf(id),
    render: () => <Screen config={{ start: { route: CODE_TAB }, world: { transcripts: { "session-panels": { items: [...items], running: waits !== undefined } }, ...(waits === undefined ? { waiting: { "session-panels": { tasks: 0, children: 0, app: "Chrome" } } } : {}), cards: waits === undefined ? [] : [{ ...waitingCard(waits, "session-panels"), access: "app", options: [...BROWSER_CARDS[waits]!] }] } }} />,
  })),
  // The frame series: the pointer moves down the panel's edge (6 frames), then presses and drags it 120 px (6 frames). shoot.mjs writes them as frames/.
  { id: "screen/polish-frames-1440", title: "The handle, frame by frame (1440 × 900)", notes: "shoot.mjs moves the pointer down the panel's edge and drags it, and writes twelve numbered frames.", width: 1440, height: 900, desktop: true, subject: subjectOf("polish-frames"), render: () => <Screen config={(code(["files"]))} /> },
  // Under 720 px wide the column is an overlay drawer over the conversation, with the same handle (320 px up to 92% of the window).
  { id: "screen/panel-edge-narrow-680", title: "The panel in a narrow window, an overlay drawer (680 × 700)", notes: "Under 720 px wide the panel covers the conversation's right side as a drawer; its edge still resizes it, 320 px up to 92% of the window.", width: 680, height: 700, desktop: true, subject: subjectOf("panel-edge-narrow-680"), render: () => <Screen config={panelEdge(true)} /> },
  ...PANEL_EDGE.flatMap((s) =>
    SIZES.map((size) => ({
      id: `screen/${s.id}-${size.tag}`,
      title: `${s.title} (${size.width} × ${size.height})`,
      notes: s.notes,
      width: size.width,
      height: size.height,
      desktop: true,
      subject: subjectOf(s.id), render: () => <Screen config={s.config} />,
    })),
  ),
  ...SCREENS.flatMap((s) =>
    SIZES.map((size) => ({
      id: `screen/${s.id}-${size.tag}`,
      title: `${s.title} (${size.width} × ${size.height})`,
      notes: s.notes,
      width: size.width,
      height: size.height,
      desktop: true,
      subject: subjectOf(s.id), render: () => <Screen config={s.config} />,
    })),
  ),
  ...OWNER.map((s) => ({ id: `screen/${s.id}-1512`, title: `${s.title} (1512 × 950)`, notes: s.notes, width: 1512, height: 950, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
  ...WHOLE.flatMap((s) => WHOLE_SIZES.map((size) => ({ id: `screen/${s.id}-${size.tag}`, title: `${s.title} (${size.width} × ${size.height})`, notes: s.notes, width: size.width, height: size.height, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> }))),
  { id: "screen/look-proposed-640", title: "A session the agent proposes, in a narrow window (640 × 640)", notes: "The card's four parts begin on one line; where it would work breaks before the two buttons do.", width: 640, height: 640, desktop: true, subject: subjectOf("look-proposed"), render: () => <Screen config={code([], [...CODE_ITEMS,
    { id: "offered", kind: "proposal", at: at(0, 15, 34), proposal: "p2", state: "open", title: "One way to round prices", task: "Make the checkout and the cart round in the same way, in one place.", root: "home/Studio/work/shop", worktree: true, knows: true }])} /> },
  { id: "screen/whole-tab-1024", title: "The pointer on a narrow tab (1024 × 700)", notes: "Three tabs that share a short row show how their names begin; under the pointer a tab shows its whole name.", width: 1024, height: 700, desktop: true, subject: ".cl-tab", render: () => <Screen config={{ ...busy(), act: { kind: "hover", target: ".cl-tabs__scroll[data-tight] > .cl-tab:not([data-selected]) .cl-tab__main", y: 0.5 } }} /> },
  { id: "screen/tab-cross-1024", title: "The pointer on a narrow tab's cross (1024 × 700)", notes: "The cross comes over the end of the narrow tab's name, which fades out before it; no tab and no name moves.", width: 1024, height: 700, desktop: true, subject: ".cl-tab", render: () => <Screen config={{ ...busy(), act: { kind: "hover", target: ".cl-tabs__scroll[data-tight] > .cl-tab:not([data-selected]) .cl-tab__close" } }} /> },
  ...PANEL_BAR.map((s) => ({ id: `screen/${s.id}`, title: `${s.title} (${s.width} × ${s.height})`, notes: s.notes, width: s.width, height: s.height, desktop: true, subject: s.id.startsWith("own-panels") ? subjectOf(s.id) : s.id.startsWith("panel-options") ? ".cl-window__panel [data-panel-options] [data-panel-option]" : s.id.startsWith("files-long") ? ".cl-window__panel .cl-files-title" : ".cl-window__panel .cl-panel-tabs [role=tab]", render: () => <Screen config={s.config} /> })),
  ...[...NEW_SESSION, ...CHAT_SCREENS].map((s) => ({ id: `screen/${s.id}-1440`, title: s.title, notes: s.notes, width: 1440, height: 900, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
  ...TAB_SCREENS.flatMap((s) => TAB_SIZES.map((size) => ({ id: `screen/${s.id}-${size.tag}`, title: `${s.title} (${size.width} × ${size.height})`, notes: s.notes, width: size.width, height: size.height, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> }))),
  ...SEARCH.map((s) => ({ id: `screen/${s.id}`, title: s.title, notes: s.notes, width: s.width ?? 1280, height: s.height ?? 800, desktop: true, subject: s.id === "places-hidden" ? ".cl-window__places" : s.id === "search-none" ? ".cl-search__none" : s.id === "search-row" ? ".cl-search__dots" : s.id === "search-beside" ? ".cl-search__beside img" : s.id === "search-files" ? ".cl-search__tile img" : s.id === "search-compose" ? ".cl-search .cv-start__box" : ".cl-search__row", render: () => <Screen config={s.config} /> })),
  ...SMALL.map((s) => ({ id: `screen/${s.id}`, title: `${s.title} (380 × 520)`, notes: s.notes, width: 380, height: 520, desktop: true, subject: [".cl-small__stop", ".cl-conv__viewport"], render: () => <Screen config={s.config} /> })),
  { id: "screen/small-window-place", title: "Where the small window stands (1512 × 982)", notes: "Bottom right of the screen the agent works on, clear of the Dock and the menu bar, over the app it works in (a stand-in).", width: 1512, height: 982, subject: [".cl-small__stop", ".cl-conv__viewport"],
    render: () => (
      <div className="g-desk">
        <div className="g-desk__menus" />
        <div className="g-desk__app"><div className="g-desk__slides"><i /><i /><i /></div><div className="g-desk__slide"><b>14 May</b><span>Harbour evening</span><span>Doors at six</span><span>Bring a lamp</span></div></div>
        <div className="g-desk__small"><Screen config={SMALL[0]!.config} /><span className="g-frame__controls" aria-hidden="true"><span /><span /><span /></span></div>
        <div className="g-desk__dock">{[0, 1, 2, 3, 4, 5].map((i) => <i key={i} />)}</div>
      </div>
    ) },
  ...M2.map((s) => ({ id: `screen/${s.id}-1440`, title: `${s.title} (1440 × 900)`, notes: s.notes, width: 1440, height: 900, desktop: true, subject: subjectOf(s.id), render: () => <Screen config={s.config} /> })),
];

/** The M2 screens' ids, for the gallery test. */
export const M2_SCREENS = M2.map((s) => `screen/${s.id}-1440`);

/** MOSS Code opening: the start page in its states, and at five moments of its leaving. */
export const startStories: Story[] = (["starting", "slow", "failed", 300, 480, 580, 720, 920] as const).map((state) => ({
  id: `daybreak/code-start-${state}`, title: `MOSS Code opens · ${typeof state === "number" ? `${state} ms into the app` : state}`, width: 1100, height: 760, desktop: true,
  subject: state === "slow" || state === "failed" ? ".start-card" : state === "starting" || state === 300 ? ".start-mark" : ".start-page",
  render: () => <Opening state={state} />,
}));

/** The start page still, in each of its states and at five moments of its leaving, over the default shell. */
function Opening({ state }: { state: StartState }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => startStill(box.current!, "MOSS Code", state, "Studio"), [state]);
  return <div style={{ position: "relative", height: "100%", transform: "translate(0)" }}><Screen config={tabbed(FIVE, "session-hub", { "session-hub": { items: CODE_ITEMS } })} /><div ref={box} /></div>;
}
