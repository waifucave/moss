// The conversation on the runtime: the core's events projected into the view's items, and the entry that reads them.
import { GATHER } from "../client/live-output";
import { bridgeCalls, card, deviceView, fakeApi, fakeCore, settle, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { NOTE_GRACE_MS } from "../client/card-notes";
import type { EntryComponent } from "../client/local";
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PluginApi } from "@waifucave/moss-plugin-sdk";
import { EMPTY_STRINGS, setWindowStrings, toldWords } from "@waifucave/moss-plugin-sdk/ui";
import { besideIt, ConversationEntry, followedFrom } from "../client/entry";
import { project, toolHint, type CoreEvent } from "../client/project";
import type { ApprovalItem, BotItem, NoteItem, ToolItem } from "../client/types";

afterEach(cleanup);

let seq = 0;
const ev = (type: string, extra: Record<string, unknown> = {}): CoreEvent => ({ type, seq: ++seq, ts: 1_000 + seq, ...extra });

describe("project", () => {
  test("the latest history failure offers shortening instead of sending again", () => {
    const round = (code: string) => [ev("turn_started"), ev("agent_error", { code, message: "why" }), ev("turn_completed", { stopReason: "error" })];
    for (const code of ["malformed_request", "context_overflow"]) {
      expect(project(round(code)).items).toMatchObject([{ kind: "note", text: "why", failureCode: code, shorten: true }]);
      expect(project(round(code)).items[0]).not.toHaveProperty("retry");
    }
    for (const note of project([...round("malformed_request"), ...round("history_still_invalid")]).items) {
      expect(note).not.toHaveProperty("retry");
      expect(note).not.toHaveProperty("shorten");
    }
    expect(project(round("network")).items[0]).toMatchObject({ retry: true, failureCode: "network" });
    const late = project([ev("turn_started"), ev("turn_completed", { stopReason: "error" }), ev("agent_error", { code: "future", message: "provider text" })]);
    expect(late.items[0]).toMatchObject({ failureCode: "future", text: "provider text" });
    expect(project(round("retry_still_failed")).items[0]).not.toHaveProperty("retry");
    const saved = [ev("turn_started"), ev("agent_error", { code: "malformed_request", message: "why", detail: "tool_result" }), ev("turn_completed", { stopReason: "error" })];
    expect(project([...saved, ...round("server")]).items).toMatchObject([{ kind: "note", failureDetail: "tool_result" }, { kind: "note", retry: true }]);
  });
  test("in MOSS Code a failed turn keeps Try again whatever its code, except where the same message can only fail again; a bot's keeps its own few", () => {
    const round = (code: string | undefined) => [ev("turn_started"), ev("agent_error", { ...(code === undefined ? {} : { code }), message: "why" }), ev("turn_completed", { stopReason: "error" })];
    const offers = (code: string | undefined, coding: boolean) => {
      const note = project(round(code), { coding }).items.at(-1) as { retry?: true; shorten?: true };
      return note.shorten ? "shorten" : note.retry ? "again" : "none";
    };
    const helpless = { context_overflow: "shorten", malformed_request: "shorten", image_limit: "none", history_still_invalid: "none", retry_still_failed: "none" } as Record<string, string>;
    // The codes that have a sentence of their own (`failure-codes.json` of the plugin SDK).
    const codes = "network rate_limit server auth billing model_not_found access_denied context_overflow malformed_request image_limit request_conflict bad_request max_output_tokens max_turns max_budget structured_output_exhausted tool_failure unknown_error refusal pause_turn_limit data_retention aborted process_death protocol_decode connection_closed store_error store_lease history_still_invalid retry_still_failed".split(" ");
    for (const code of [undefined, "a_later_code", ...codes]) expect([code, offers(code, true)]).toEqual([code, helpless[code ?? ""] ?? "again"]);
    for (const code of ["rate_limit", "auth", "bad_request", "unknown_error"]) expect([code, offers(code, false)]).toEqual([code, "none"]);
  });
  test("a failed turn shows one line: the engine's reason when it gave one (before or after the turn's end), the plain line when not", () => {
    const lines = (events: CoreEvent[]) => project(events).items.filter((i) => i.kind === "note").map((i) => (i as { text: string }).text);
    expect(lines([ev("user_message", { text: "go" }), ev("turn_started"), ev("hook_notice", { text: "The provider said: credit balance too low", level: "notice" }), ev("turn_completed", { stopReason: "error" })])).toEqual(["The provider said: credit balance too low"]);
    expect(lines([ev("turn_started"), ev("turn_completed", { stopReason: "error" }), ev("hook_notice", { text: "The provider said: rate limited", level: "notice" })])).toEqual(["The provider said: rate limited"]);
    expect(lines([ev("turn_started"), ev("turn_completed", { stopReason: "error" })])).toEqual(["The turn ended with an error."]);
    // A notice of a turn that went well, or another level, makes no line and no reason for the next failure.
    expect(lines([ev("turn_started"), ev("hook_notice", { text: "x", level: "notice" }), ev("turn_completed", { stopReason: "end_turn" }), ev("turn_started"), ev("turn_completed", { stopReason: "error" })])).toEqual(["The turn ended with an error."]);
    expect(lines([ev("turn_started"), ev("hook_notice", { text: "careful", level: "warning" }), ev("turn_completed", { stopReason: "error" })])).toEqual(["The turn ended with an error."]);
    // The runtime's own warning is a line of its own beside the failure's.
    expect(lines([ev("turn_started"), ev("continuity_warning", { warning: "runtime_notice", text: "careful" }), ev("turn_completed", { stopReason: "error" })])).toEqual(["careful", "The turn ended with an error."]);
  });

  test("a turn the local model answered for want of a connection says so; the runtime's other notices make no line", () => {
    const notes = (warning: string) => project([ev("user_message", { text: "go" }), ev("turn_started"), ev("continuity_warning", { warning, text: "No connection: answered by Small." })]).items.filter((i) => i.kind === "note");
    expect(notes("local_model")).toMatchObject([{ text: "No connection: answered by Small.", tone: "info" }]);
    expect(notes("waiting_for_internet")).toMatchObject([{ tone: "info" }]);
    expect(notes("project_rules_unfinished")).toMatchObject([{ tone: "info", notice: "project_rules_unfinished" }]);
    expect(notes("compacted")).toEqual([]);
  });

  test("a project's rules that a cut-short save left unfinished are told in the window's language", () => {
    setWindowStrings({ lang: "ja", strings: {} });
    try {
      const [note] = project([ev("turn_started"), ev("continuity_warning", { warning: "project_rules_unfinished", text: "/a/.claude/settings.json couldn't be finished after a save of it was cut short, so this project's rules in it, what it never allows among them, may not apply here. Check that file." })]).items;
      const { text, notice, told } = note as NoteItem;
      expect(toldWords(told, text, notice)).toStartWith("/a/.claude/settings.jsonの保存が途中で止まり");
    } finally { setWindowStrings(EMPTY_STRINGS); }
  });

  test("a call the core cut off (a stop, a restart) reads as interrupted, not failed, and nothing runs after the turn's end", () => {
    const p = project([
      ev("user_message", { text: "Use the tool", device: "dev_studio" }),
      ev("turn_started"),
      ev("tool_call", { callId: "c1", name: "Echo", argsJson: "{}" }),
      ev("tool_result", { callId: "c1", output: "Interrupted: MOSS stopped while this call ran.", isError: true, interrupted: true }),
      ev("turn_completed", { stopReason: "aborted" }),
    ]);
    const call = p.items.find((i): i is ToolItem => i.kind === "tool");
    expect(call?.call.status).toBe("interrupted");
    expect(p.turn.running).toBe(false);
    // A tool's own error still reads as failed.
    const failed = project([ev("turn_started"), ev("tool_call", { callId: "c2", name: "Bash" }), ev("tool_result", { callId: "c2", output: "exit 1", isError: true })]);
    expect(failed.items.find((i): i is ToolItem => i.kind === "tool")?.call.status).toBe("failed");
  });

  test("a provider asked again is said from the second time on, and no longer once words come", () => {
    const asked = (attempt: number) => ev("provider_retry", { attempt, maxRetries: 10, retryDelayMs: 1_000, status: null, message: "unknown" });
    const begun = [ev("user_message", { text: "go" }), ev("turn_started")];
    expect(project([...begun, asked(1)]).turn.phase).toBe("thinking");
    expect(project([...begun, asked(1), asked(2)]).turn).toMatchObject({ running: true, phase: "retrying", retry: { attempt: 2, maxRetries: 10, status: null, forMs: 6_000 } });
    expect(project([...begun, asked(2), ev("assistant_delta", { delta: "Yes" })]).turn.phase).toBe("working");
    expect(project([...begun, ev("turn_completed", { stopReason: "end_turn" }), asked(3)]).turn.running).toBe(false);
  });

  test("a code session says that the local model is being loaded while it is, then that it thinks", () => {
    const begun = [ev("user_message", { text: "go" }), ev("turn_started")], loads = ev("turn_step", { text: "Loading the local model" }), there = ev("turn_step", { text: null });
    const phase = (...events: CoreEvent[]) => project([...begun, ...events], { coding: true }).turn.phase;
    expect([phase(loads), phase(loads, there), phase(ev("assistant_delta", { delta: "Yes" }), there)]).toEqual(["loading", "thinking", "working"]);
    expect(project([...begun, loads], { coding: true }).items).toHaveLength(1);
    expect(project([...begun, ev("turn_completed", { stopReason: "end_turn" }), loads], { coding: true }).turn.running).toBe(false);
  });

  test("a session opened while it writes shows the answer from its first word, goes on in the same row, and is never shortened by the same news told again", () => {
    const said = (events: CoreEvent[]) => project(events).items.filter((i): i is BotItem => i.kind === "bot").map((i) => [i.text, i.streaming === true]);
    const opened = [ev("turn_started"), ev("reply_bubble", { first: true, text: "Year one. The shop" }), ev("assistant_delta", { delta: " opened" })];
    expect(said(opened)).toEqual([["Year one. The shop opened", true]]);
    expect(said([...opened, ev("reply_bubble", { first: true, text: "Year one." })])).toEqual([["Year one. The shop opened", true]]);
    expect(said([...opened, ev("reply_bubble", { first: true, text: "Year one. The shop opened in May" })])).toEqual([["Year one. The shop opened in May", true]]);
    expect(said([...opened, ev("assistant_message", { text: "Year one. The shop opened in May." })])).toEqual([["Year one. The shop opened in May.", false]]);
  });

  test("a turn: the user's message, streamed text, a tool call with its diff, and the answer", () => {
    const p = project([
      ev("user_message", { text: "Fix the dates", device: "dev_studio" }),
      ev("turn_started"),
      ev("assistant_delta", { delta: "Look" }),
      ev("assistant_delta", { delta: "ing." }),
      ev("assistant_message", { text: "Looking." }),
      ev("tool_call", { callId: "c1", name: "Edit", argsJson: JSON.stringify({ file_path: "src/csv.ts" }), computer: "Studio" }),
      ev("tool_result", { callId: "c1", output: "ok", fileDiff: { path: "src/csv.ts", added: 4, removed: 2, diffId: "d1" } }),
      ev("assistant_message", { text: "Fixed." }),
      ev("turn_completed", { stopReason: "end_turn" }),
      ev("session_titled", { title: "CSV dates" }),
    ], { name: (kind, id) => (kind === "device" && id === "dev_studio" ? "Studio" : undefined) });
    expect(p.items.map((i) => i.kind)).toEqual(["user", "bot", "tool", "bot"]);
    expect(p.items[0]).toMatchObject({ text: "Fix the dates", device: { id: "dev_studio", name: "Studio" } });
    expect((p.items[1] as BotItem).text).toBe("Looking.");
    expect((p.items[1] as BotItem).streaming).toBeUndefined();
    expect((p.items[2] as ToolItem).call).toEqual({ callId: "c1", name: "Edit", status: "succeeded", detail: "src/csv.ts", computer: "Studio", output: "ok", diff: { path: "src/csv.ts", added: 4, removed: 2, diffId: "d1" } });
    expect(p.turn).toEqual({ running: false });
    expect(p.title).toBe("CSV dates");
  });

  test("a card: the call waits, the turn waits; approved, the call runs again", () => {
    const pending = [
      ev("turn_started"),
      ev("tool_call", { callId: "c2", name: "Bash", argsJson: JSON.stringify({ command: "git push\n--force" }) }),
      ev("card_pending", { card: { id: "card-1", kind: "tool", computer: "Studio", options: [{ id: "allow", kind: "approve" }, { id: "deny", kind: "deny" }] } }),
    ];
    const waiting = project(pending);
    expect((waiting.items[0] as ToolItem).call).toMatchObject({ status: "waiting", detail: "git push" });
    expect(waiting.items[1]).toMatchObject({ kind: "approval", cardId: "card-1", state: "pending", computer: "Studio", cardKind: "tool" });
    expect(waiting.items[1]).not.toHaveProperty("away");
    expect(waiting.turn).toEqual({ running: true, phase: "waiting", startedAt: pending[0]!.ts as number });
    const approved = project([...pending, ev("card_resolved", { id: "card-1", outcome: "approved", device: "dev_iphone" })], { name: () => "iPhone" });
    expect((approved.items[0] as ToolItem).call.status).toBe("running");
    expect(approved.items[1] as ApprovalItem).toMatchObject({ state: "approved", answeredOn: "iPhone" });
    expect(approved.turn.phase).toBe("working");
    const denied = project([...pending, ev("card_resolved", { id: "card-1", outcome: "denied" })]);
    expect((denied.items[0] as ToolItem).call.status).toBe("interrupted");
  });

  test("an interrupted turn marks the text cut short and the running calls interrupted; an error adds a note", () => {
    const p = project([ev("turn_started"), ev("assistant_delta", { delta: "Half" }), ev("tool_call", { callId: "c3", name: "Read" }), ev("turn_completed", { stopReason: "aborted" })]);
    expect((p.items[0] as BotItem).interrupted).toBe(true);
    expect((p.items[1] as ToolItem).call.status).toBe("interrupted");
    expect(project([ev("turn_started"), ev("turn_completed", { stopReason: "error" })]).items).toMatchObject([{ kind: "note", tone: "error" }]);
  });

  test("the failed turn's note offers Try again only while it is the last thing, and no turn is running", () => {
    const failed = [ev("user_message", { text: "hi" }), ev("turn_started"), ev("turn_completed", { stopReason: "error" })];
    expect(project(failed).items.at(-1)).toMatchObject({ kind: "note", tone: "error", retry: true });
    // A later message or turn, or a success, and an earlier failure shows no button.
    for (const later of [[ev("user_message", { text: "again" })], [ev("user_message", { text: "again" }), ev("turn_started")], [ev("turn_started"), ev("turn_completed", { stopReason: "end_turn" })]]) {
      const notes = project([...failed, ...later]).items.filter((i) => i.kind === "note");
      expect(notes).toMatchObject([{ tone: "error" }]);
      expect((notes[0] as { retry?: true }).retry).toBeUndefined();
    }
    expect((project([ev("turn_started"), ev("turn_completed", { stopReason: "aborted" })]).items.at(-1) as { retry?: true } | undefined)?.retry).toBeUndefined();
  });

  test("a finished agent's backend is shown by its display name when the projection is given the names, and by its id otherwise", () => {
    const events = [ev("agent_finished", { agent: "agent-1", backend: "moss-code", stopReason: "end_turn", text: "Done." })];
    expect(project(events, { backend: (id) => ({ "moss-code": "MOSS's coding agent" } as Record<string, string>)[id] }).items[0]).toMatchObject({ task: { backend: "MOSS's coding agent" } });
    expect(project(events, { backend: () => undefined }).items[0]).toMatchObject({ task: { backend: "moss-code" } });
    expect(project(events).items[0]).toMatchObject({ task: { backend: "moss-code" } });
  });

  test("another session's message is a report row naming the sender, before the answer it caused, never the user's bubble", () => {
    const events = [
      ev("session_message", { fromSession: "agent_Mw", text: "PING" }),
      ev("turn_started"),
      ev("assistant_message", { text: "OK" }),
      ev("turn_completed", { stopReason: "end_turn" }),
    ];
    const p = project(events, { name: (kind, id) => (kind === "session" && id === "agent_Mw" ? "Claude Code" : undefined) });
    expect(p.items.map((i) => i.kind)).toEqual(["agent-report", "bot"]);
    expect(p.items[0]).toMatchObject({ kind: "agent-report", text: "PING", folded: false, from: { kind: "session", id: "agent_Mw", name: "Claude Code" } });
    // No name known: the id, as for the other senders.
    expect(project(events).items[0]).toMatchObject({ from: { name: "agent_Mw" } });
  });

  test("a message's own line stands on its row, at the receiver and on the sender's step; without one the step has the message's beginning, and a notice alone whom it is of", () => {
    const p = project([
      ev("session_message", { fromSession: "c_1", text: "The API moved to v2.", summary: "API v2\nis out" }),
      ev("bot_message", { from: "luna", text: "Done." }),
      ev("tool_call", { callId: "s1", name: "mcp__moss_0123456789abcdef__SendMessage", argsJson: JSON.stringify({ to: "c_2", message: "Please update the client.", summary: "Update the client" }) }),
      ev("tool_call", { callId: "s2", name: "SendMessage", argsJson: JSON.stringify({ to: "luna", message: "Hi.\nHow is the draft?" }) }),
      ev("tool_call", { callId: "s3", name: "Tool: moss/SendMessage", argsJson: JSON.stringify({ server: "moss", arguments: { to: "luna", message: "The proofs are in." } }) }),
      ev("tool_call", { callId: "s4", name: "SendMessage", argsJson: JSON.stringify({ to: "luna", notifyWhenIdle: true }) }),
    ]);
    expect(p.items.map((i) => (i.kind === "agent-report" ? i.summary : i.kind === "tool" ? i.call.detail : "?"))).toEqual(["API v2 is out", undefined, "Update the client", "Hi.", "The proofs are in.", "luna"]);
  });

  test("questions, reports from bots, agents and plugins, finished agents and notes; a routine's own result draws nothing", () => {
    const p = project([
      ev("question_asked", { callId: "q1", questions: [{ question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B", description: "the second" }], multiSelect: false }] }),
      ev("question_resolved", { callId: "q1", answers: { "Which?": "A" } }),
      ev("bot_message", { from: "luna", text: "Done with the brief." }),
      ev("agent_message", { agent: "agent-1", text: "Halfway." }),
      ev("plugin_message", { from: { pluginId: "tarot-panel" }, text: "The Star", app: { callId: "c9" } }),
      ev("agent_finished", { agent: "agent-1", backend: "Codex", stopReason: "end_turn", text: "All fixed." }),
      ev("routine_result", { routine: "weather", name: "Weather", computer: "Studio", text: "Rain at 3", sideThread: "t1" }),
      ev("note", { from: { kind: "plugin", pluginId: "lint-guard" }, label: "Blocked", text: "a write to package-lock.json" }),
      ev("approval_requested", { toolName: "Bash", summary: "rm -rf build" }),
      ev("approval_resolved", { approved: false }),
      ev("something_new"),
    ], { name: (kind, id) => (({ "bot:luna": "Luna", "agent:agent-1": "Codex", "plugin:tarot-panel": "Tarot panel" }) as Record<string, string>)[`${kind}:${id}`] });
    expect(p.items.map((i) => i.kind)).toEqual(["question", "agent-report", "agent-report", "agent-report", "task-notification", "note", "note", "note"]);
    expect(p.items[0]).toMatchObject({ state: "answered", answers: { "Which?": "A" }, questions: [{ question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B", description: "the second" }], multiSelect: false }] });
    expect(p.items.slice(1, 4).map((i) => (i.kind === "agent-report" ? i.from.name : ""))).toEqual(["Luna", "Codex", "Tarot panel"]);
    expect(p.items[4]).toMatchObject({ status: "completed", report: "All fixed.", task: { kind: "agent", agentId: "agent-1", name: "Codex", backend: "Codex" } });
    expect(p.items.slice(5).map((i) => (i.kind === "note" ? i.text : ""))).toEqual(["Blocked: a write to package-lock.json", "Asked to use Bash: rm -rf build", "Denied"]);
  });

  test("a routine report given as a notification is not drawn; the bot's written reply carries its run", () => {
    const p = project([
      ev("routine_notification", { routine: "weather", name: "Weather", sideThread: "t1", text: "Rain at 3, raw report", failed: false, at: 5 }),
      ev("turn_started"),
      ev("assistant_message", { text: "Rain at 3 today." }),
      ev("turn_completed", { stopReason: "end_turn" }),
    ]);
    expect(p.items.map((i) => i.kind)).toEqual(["bot"]);
    expect(p.items[0]).toMatchObject({ kind: "bot", text: "Rain at 3 today.", threadId: "t1" });
    expect(JSON.stringify(p.items)).not.toContain("raw report");
    // A notification its turn never wrote up carries no run into the next turn's reply.
    const unwritten = project([
      ev("routine_notification", { routine: "weather", name: "Weather", sideThread: "t1", text: "raw", failed: true }),
      ev("turn_started"),
      ev("turn_completed", { stopReason: "error" }),
      ev("assistant_message", { text: "unrelated" }),
    ]);
    expect(unwritten.items.map((i) => i.kind)).toEqual(["note", "bot"]);
    expect(unwritten.items[1]).not.toHaveProperty("threadId");
    // A quiet turn (the bot deliberately says nothing for a nothing-new report) draws no bubble at all.
    const quiet = project([
      ev("routine_notification", { routine: "watch", name: "Release watch", sideThread: "t9", text: "No new releases.", failed: false }),
      ev("turn_started"),
      ev("assistant_delta", { delta: "" }),
      ev("assistant_message", { text: "" }),
      ev("turn_completed", { stopReason: "end_turn" }),
    ]);
    expect(quiet.items).toEqual([]);
    expect(quiet.turn.running).toBe(false);
    expect(quiet.items.some((i) => i.kind === "bot")).toBe(false);
  });

  test("a tool's hint is its command's first line, a path, a URL or a query", () => {
    expect(toolHint(JSON.stringify({ command: "a\nb" }))).toBe("a");
    expect(toolHint(JSON.stringify({ url: "https://x.example" }))).toBe("https://x.example");
    expect(toolHint("not json")).toBeUndefined();
    expect(toolHint(undefined)).toBeUndefined();
  });
});

describe("the conversation entry", () => {
  const HISTORY = [ev("user_message", { text: "Hello there" }), ev("assistant_message", { text: "Hi! What can I do?" })];

  function mount(extra: { userSend?: (to: unknown, message: { text: string }) => Promise<unknown>; calls?: Record<string, (p: never) => unknown>; file?: (p: { action: string; n?: number }) => unknown; follow?: NonNullable<PluginApi["sessions"]>["follow"]; props?: Record<string, unknown>; kind?: string | Promise<never>; seen?: number; sessions?: { id: string; kind: string; bot?: string; backend?: string; title?: string }[]; liveHistory?: () => Promise<{ events: CoreEvent[]; hasMore: boolean }>; archived?: boolean; entries?: Parameters<typeof runtimeWith>[0]["entries"]; component?: EntryComponent; history?: (p: { cursor?: string }) => { events: CoreEvent[]; cursor?: string }; bots?: unknown[]; tokens?: Record<string, number>; action?: (p: unknown) => unknown; cards?: { list: CardMeta[]; listeners: Set<() => void> } } = {}) {
    let listener: ((e: CoreEvent) => void) | undefined;
    const core = fakeCore({
      "archive.history": extra.history ?? (() => ({ events: [ev("user_message", { text: "From the old app" }), ev("approval_requested", { toolName: "Bash" })] })),
      ...(extra.file ? { "session.replyFileOpen": extra.file } : {}),
      ...(extra.action ? { "conversation.messageAction": extra.action } : {}),
      "session.organize": () => ({ ok: true }),
      ...extra.calls,
    } as never);
    const api = fakeApi({
      // Code sessions (`sessions.*`), as MOSS Code's window reads them.
      devices: { list: async () => [deviceView("d1", "Studio", { isThis: true })], watch: () => () => undefined },
      sessions: {
        list: async () => (extra.sessions ?? []) as never,
        watch: () => () => undefined,
        get: async (session: string) => ({ ...extra.sessions?.find((s) => s.id === session), id: session, kind: await (extra.kind ?? "bot"), ...(extra.seen === undefined ? {} : { seen: extra.seen }) }) as never,
        history: extra.liveHistory ?? (async () => ({ events: HISTORY, hasMore: false })),
        follow: extra.follow ?? ((_s, l) => {
          listener = l;
          return () => (listener = undefined);
        }),
      },
    });
    const runtime = runtimeWith({
      api: () => api,
      core: () => core,
      spot: (name) => (name === "conversation.message" ? { shape: "keyed", keep: ["approval"] } : name === "conversation.message.extra" || name === "conversation.message.action" ? { shape: "list" } : undefined),
      entries: extra.entries ?? [],
      component: () => extra.component,
      ...(extra.userSend ? { userSend: () => extra.userSend! } : {}),
      ...(extra.tokens ? { tokens: () => extra.tokens! } : {}),
      ...(extra.cards
        ? {
            approvals: { cards: () => extra.cards!.list, subscribe: (l: () => void) => { extra.cards!.listeners.add(l); return () => void extra.cards!.listeners.delete(l); } },
          }
        : {}),
    });
    render(
      <TestLayer runtime={runtime}>
        <ConversationEntry props={{ bot: { id: "alpha", name: "Alpha" }, session: "s_alpha", now: 2_000, ...(extra.archived ? { archived: true } : {}), ...(extra.props ?? {}) } as never} />
      </TestLayer>,
    );
    return { core, push: (e: CoreEvent) => listener?.(e) };
  }

  test("a coding session's agent is named after what it works on, a bot's after what it is", async () => {
    const liveHistory = async () => ({ events: [ev("agent_message", { agent: "agent-1", text: "Halfway." })], hasMore: false });
    const agent = { id: "agent-1", kind: "agent", backend: "Codex", title: "The orders page" };
    for (const [own, name] of [[{ id: "s_alpha", kind: "coding" }, "The orders page"], [{ id: "s_alpha", kind: "bot", bot: "alpha" }, "Codex"]] as const) {
      mount({ kind: own.kind, liveHistory, sessions: [own, agent] });
      await act(() => settle());
      expect(screen.getByRole("button", { name: `Message from agent ${name}` })).toBeTruthy();
      cleanup();
    }
  });

  /** The pictures asked for from now on: this world serves none, so each has failed already when it is looked for. */
  const picturesTried = () => {
    const tried: string[] = [], set = HTMLImageElement.prototype.setAttribute;
    HTMLImageElement.prototype.setAttribute = function (name: string, value: string) { if (name === "src" && !tried.includes(value)) tried.push(value); set.call(this, name, value); };
    return { tried, stop: () => { HTMLImageElement.prototype.setAttribute = set; } };
  };

  test("agents sent off together are one row, and the session's own word on them says who still works", async () => {
    const sent = (callId: string) => [ev("tool_call", { callId, name: "Agent", argsJson: "{}" })];
    const events = [ev("user_message", { text: "go" }), ...sent("a1"), ...sent("a2"), ev("tool_result", { callId: "a1", output: "started" }), ev("tool_result", { callId: "a2", output: "started" }),
      ev("tool_call", { callId: "r1", parentCallId: "a1", name: "Read", argsJson: "{}" }), ev("tool_result", { callId: "r1", parentCallId: "a1", output: "x" })];
    const { core } = mount({ kind: "coding", calls: { "session.pins": () => ({ pins: [] }) } as never, liveHistory: async () => ({ events, hasMore: false }), props: { sessionKind: "coding" } });
    await act(() => settle());
    const says = async (...running: string[]) => {
      const subagents = ["a1", "a2"].map((id) => ({ id, name: "Look", state: running.includes(id) ? "running" : "done", startedAt: 1 }));
      await act(async () => { core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", subagents } }); await settle(); });
      return [...document.querySelectorAll(".cl-conv-tools__sentence")].map((e) => e.textContent);
    };
    expect([await says("a1", "a2"), await says("a2"), await says()]).toEqual([["Running 2 agents"], ["Running 2 agents (1 finished)"], ["Started 2 agents"]]);
  });

  test("a task of many agents is one row with the session's own count, which leads to the background tasks; the line below counts them, as agents, only once something newer was said", async () => {
    const events = [ev("user_message", { text: "go" }), ev("tool_call", { callId: "w1", name: "Workflow", argsJson: "{}" }), ev("tool_result", { callId: "w1", output: "launched" }), ev("turn_completed", { stopReason: "end_turn" })];
    const opened: string[] = [];
    const { core, push } = mount({ kind: "coding", calls: { "session.pins": () => ({ pins: [] }) } as never, liveHistory: async () => ({ events, hasMore: false }), props: { sessionKind: "coding", onOpenTasks: () => { opened.push("tasks"); } } });
    await act(() => settle());
    const says = async (manyAgents?: object) => {
      await act(async () => { core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", ...(manyAgents === undefined ? {} : { manyAgents, waiting: { tasks: 1, children: 0 } }) } }); await settle(); });
      return [document.querySelector(".cl-conv-tools__sentence")?.textContent, /\d+ agents? working/.exec(document.body.textContent ?? "")?.[0], /command/.test(document.body.textContent ?? "")];
    };
    expect(await says({ call: "w1", running: 3, finished: 1, tokens: 5_200 })).toEqual(["Running 4 agents (1 finished) · 5.2k tokens", undefined, false]);
    fireEvent.click(document.querySelector(".cl-conv-tools__summary")!);
    expect(opened).toEqual(["tasks"]);
    await act(async () => { push(ev("user_message", { text: "and then?" })); await Bun.sleep(40); });
    expect(await says({ call: "w1", running: 3, finished: 1, tokens: 5_200 })).toEqual(["Running 4 agents (1 finished) · 5.2k tokens", "3 agents working", false]);
    expect(await says()).toEqual(["Sent off many agents", undefined, false]);
  });

  test("a remote command leads to its live output even when the viewing environment counts no local tasks", async () => {
    const events = [ev("user_message", { text: "go" }), ev("tool_call", { callId: "c", name: "Bash", argsJson: JSON.stringify({ command: "sleep 30", run_in_background: true }) }), ev("tool_result", { callId: "c", output: "ok" })];
    const opened: string[] = [];
    const remote = { id: "s_alpha", kind: "coding", computer: "Laptop" };
    mount({ kind: "coding", sessions: [remote], liveHistory: async () => ({ events, hasMore: false }),
      calls: { "session.tasks": () => ({ tasks: [{ id: "t", step: "c", state: "running", output: true }] }) },
      props: { sessionKind: "coding", onOpenTask: (id: string) => opened.push(id) },
    });
    await act(() => settle());
    await act(async () => { await Bun.sleep(GATHER.ms + 40); await settle(); });
    fireEvent.click(screen.getByRole("button", { name: "View live output" }));
    expect(opened).toEqual(["t"]);
  });

  test("a step whose command still runs in the background says so and leads to that very task, by the keyboard too; once it is over, or where nobody names its step, it is a step like any other", async () => {
    const before = GATHER.ms;
    GATHER.ms = 1;
    try {
      const step = (callId: string, args: object) => [ev("tool_call", { callId, name: "Bash", argsJson: JSON.stringify(args) }), ev("tool_result", { callId, output: "ok" })];
      const events = [ev("user_message", { text: "go" }), ...step("b1", { command: "sh wait.sh", description: "Wait for the build to finish", run_in_background: true }), ev("assistant_message", { text: "It runs." }), ...step("b2", { command: "ls", description: "List the files" }), ev("turn_completed", { stopReason: "end_turn" })];
      let tasks: object[] = [{ id: "t-1", kind: "command", title: "Wait for the build to finish", state: "running", startedAt: 1, failed: 0, canStop: true, output: true, step: "b1" }];
      const opened: string[] = [];
      const props = { sessionKind: "coding", onOpenTasks: () => { opened.push("tasks"); }, onOpenTask: (task: string) => { opened.push(task); } };
      const { core } = mount({ kind: "coding", calls: { "session.pins": () => ({ pins: [] }), "session.tasks": () => ({ tasks, running: tasks.length, finished: 0 }) } as never, liveHistory: async () => ({ events, hasMore: false }), props });
      await act(() => settle());
      const says = async (running: number) => {
        await act(async () => { core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", ...(running === 0 ? {} : { waiting: { tasks: running, children: 0 } }) } }); await settle(); });
        await act(async () => { await Bun.sleep(20); await settle(); });
        return [[...document.querySelectorAll(".cl-conv-tools__sentence")].map((e) => e.textContent), screen.queryAllByRole("button", { name: "View live output" }).length];
      };
      expect(core.calls.some((c) => c.method === "session.tasks")).toBe(false);
      expect(await says(1)).toEqual([["Waiting for the build to finish", "List the files"], 1]);
      const link = screen.getByRole("button", { name: "View live output" });
      // A button of its own beside the row's: Enter on it is its press, and the step stays shut.
      expect([link.tagName, link.closest(".cl-conv-tools__summary"), link.tabIndex]).toEqual(["BUTTON", null, 0]);
      fireEvent.click(link);
      expect([opened, document.querySelector(".cl-conv-tools")!.hasAttribute("data-open")]).toEqual([["t-1"], false]);
      // An environment that names no step for it: no way that leads to nothing.
      tasks = [{ id: "t-1", kind: "command", title: "Wait for the build to finish", state: "running", startedAt: 1, failed: 0, canStop: true, output: true }];
      expect(await says(2)).toEqual([["Wait for the build to finish", "List the files"], 0]);
      tasks = [];
      expect(await says(0)).toEqual([["Wait for the build to finish", "List the files"], 0]);
    } finally { GATHER.ms = before; }
  });

  test("a connector's step has the connector's own picture, the drawing when it has none or it doesn't load; asked only for a session with such a step", async () => {
    const { tried, stop } = picturesTried();
    const step = (callId: string, name: string) => [ev("tool_call", { callId, name, argsJson: "{}" }), ev("tool_result", { callId, output: "ok" })];
    const events = [ev("user_message", { text: "go" }), ...step("c1", "mcp__mcp-notes-notes__search"), ev("assistant_message", { text: "One." }), ...step("c2", "mcp__mcp-plain-plain__search"), ev("assistant_message", { text: "Two." }), ...step("c3", "Bash"), ...step("c4", "mcp__mcp-other-other__search"), ev("assistant_message", { text: "Three." })];
    const calls = { "session.pins": () => ({ pins: [] }), "session.connectors": () => ({ total: 2, needSignIn: 0, items: [{ plugin: "mcp-notes", name: "Notes", needSignIn: false, icon: true, servers: ["mcp-notes-notes"] }, { plugin: "mcp-other", name: "Other", needSignIn: false, icon: true, servers: ["mcp-other-other"] }, { plugin: "mcp-plain", name: "Plain", needSignIn: false, servers: ["mcp-plain-plain"] }] }) } as never;
    const { core } = mount({ kind: "coding", calls, liveHistory: async () => ({ events, hasMore: false }), props: { sessionKind: "coding" } });
    await act(() => settle());
    stop();
    const img = document.querySelector(".cl-conv-tools__connector");
    if (img !== null) fireEvent.error(img);
    // One step of three: the second's connector has none, and a run of several tools is no one connector's.
    expect(tried).toEqual(["/_icon/mcp-notes"]);
    expect([...document.querySelectorAll(".cl-conv-tools__summary .cl-conv-tools__icon")].map((m) => m.querySelector("svg") !== null)).toEqual([true, true, true]);
    expect(core.calls.filter((c) => c.method === "session.connectors").map((c) => c.params)).toEqual([{ id: "s_alpha" }]);
    cleanup();
    const plain = mount({ kind: "coding", calls, props: { sessionKind: "coding" } });
    await act(() => settle());
    expect(plain.core.calls.some((c) => c.method === "session.connectors")).toBe(false);
  });

  test("a computer use step keeps its moving sign, though OpenSky has a picture among the session's connectors", async () => {
    const { tried, stop } = picturesTried();
    const events = [ev("user_message", { text: "go" }), ev("tool_call", { callId: "c1", name: "mcp__opensky__js", argsJson: "{}" }), ev("tool_result", { callId: "c1", output: "ok" }), ev("assistant_message", { text: "One." })];
    const calls = { "session.pins": () => ({ pins: [] }), "session.connectors": () => ({ total: 1, needSignIn: 0, items: [{ plugin: "moss/opensky", name: "OpenSky computer use", needSignIn: false, icon: true, servers: ["opensky"] }] }) } as never;
    mount({ kind: "coding", calls, liveHistory: async () => ({ events, hasMore: false }), props: { sessionKind: "coding" } });
    await act(() => settle());
    stop();
    expect(tried).toEqual([]);
    expect(document.querySelector(".cl-conv-tools__summary .cl-conv-tools__icon[data-icon='computer-use'] svg")).not.toBeNull();
  });

  test("a question at the end shows the pill, a press finds it further back and a dismissal names only that reply", async () => {
    const scroll = HTMLElement.prototype.scrollIntoView;
    const visited: string[] = [];
    HTMLElement.prototype.scrollIntoView = function () { if (this.dataset.reply) visited.push(this.dataset.reply); };
    try {
      const seq = HISTORY[1]!.seq as number;
      const session = { id: "s_alpha", kind: "coding", status: "idle" };
      const { core, push } = mount({ kind: "coding", calls: { "session.read": () => ({ ok: true }) } });
      await act(() => settle());
      const change = (extra: object) => act(async () => { core.emit("session_changed", { session: { ...session, ...extra } }); await settle(); });
      const question = { inputQuestion: { seq, start: 4, end: 18 } };
      const pill = () => screen.queryByRole("button", { name: "Needs your input" });
      expect(pill()).toBeNull();
      await change(question);
      expect(pill()).toBeTruthy();
      await act(async () => { push(ev("assistant_message", { text: "The files are ready." })); await Bun.sleep(40); });
      fireEvent.click(pill()!);
      expect(visited.at(-1)).toBe(String(seq));
      await change({ ...question, needsYou: { cards: 1, questions: 0 } });
      expect(pill()).toBeNull();
      await change(question);
      fireEvent.click(screen.getByRole("button", { name: "Dismiss reminder" }));
      expect(core.calls.filter((c) => c.method === "session.read").at(-1)?.params).toEqual({ id: "s_alpha", dismissQuestion: seq });
      await change({});
      expect(pill()).toBeNull();
    } finally { HTMLElement.prototype.scrollIntoView = scroll; }
  });

  test("an answer is pinned and taken off in the engine's keeping, read again when another window changed it; a bot's conversation and a side chat have none", async () => {
    let pins: number[] = [];
    const calls = { "session.pins": () => ({ pins: pins.map((seq) => ({ seq, at: 1, text: "x" })) }), "session.pin": ({ seq, on }: { seq: number; on: boolean }) => { pins = on ? [...pins, seq] : pins.filter((p) => p !== seq); return { ok: true }; } } as never;
    const { core } = mount({ kind: "coding", calls });
    await act(() => settle());
    const button = () => document.querySelector<HTMLButtonElement>("[data-pin]");
    const press = async () => { await act(async () => { button()!.click(); await settle(); }); };
    expect(button()!.getAttribute("aria-pressed")).toBe("false");
    await press();
    expect([pins.length, button()!.getAttribute("aria-pressed")]).toEqual([1, "true"]);
    pins = [];
    await act(async () => { core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", pins: 5 } }); await settle(); });
    expect(button()!.getAttribute("aria-pressed")).toBe("false");
    for (const other of [{ kind: "bot" }, { kind: "coding", props: { sendOnTo: "s_main" } }]) {
      cleanup();
      mount({ ...other, calls });
      await act(() => settle());
      expect(button()).toBeNull();
    }
  });

  test("how far a session was seen is the engine's to keep: the line stands after it, the end is said once it was looked at, and another device's reading takes the line away; a bot's has none", async () => {
    const focus = spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      const history = [ev("user_message", { text: "go" }), ev("assistant_message", { text: "One." }), ev("user_message", { text: "on" }), ev("assistant_message", { text: "Two." })];
      const seqs = history.map((e) => e.seq as number);
      const calls = { "session.read": () => ({ ok: true }) } as never;
      const liveHistory = async () => ({ events: history, hasMore: false });
      const line = () => document.querySelector(".cl-conv-new")?.nextElementSibling?.textContent ?? null;
      const { core } = mount({ kind: "coding", seen: seqs[1]!, liveHistory, calls });
      await act(() => settle());
      expect(line()).toContain("Two.");
      const read = () => core.calls.filter((c) => (c.method as string) === "session.read").map((c) => c.params);
      expect(read()).toEqual([]);
      focus.mockReturnValue(true);
      await act(async () => { fireEvent.focus(window); await settle(); });
      expect([read(), line()]).toEqual([[{ id: "s_alpha", upTo: seqs[3] }], expect.stringContaining("Two.")]);
      cleanup();
      focus.mockReturnValue(false);
      const other = mount({ kind: "coding", seen: seqs[1]!, liveHistory, calls }).core;
      await act(() => settle());
      expect(line()).toContain("Two.");
      await act(async () => { other.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", seen: seqs[3] } }); await settle(); });
      expect(line()).toBeNull();
      cleanup();
      mount({ kind: "bot", seen: seqs[1]!, liveHistory, calls });
      await act(() => settle());
      expect([line(), document.querySelector(".cl-conv") !== null]).toEqual([null, true]);
    } finally { focus.mockRestore(); }
  });

  test("a chat shows a turn's work as one line and its answer; Ctrl+O shows every step, and the short view again", async () => {
    const history = [ev("user_message", { text: "go" }), ev("tool_call", { callId: "a1", name: "Bash", argsJson: JSON.stringify({ command: "bun test" }) }), ev("tool_result", { callId: "a1", output: "3 pass" }), ev("assistant_message", { text: "Now the sum." }), ev("tool_call", { callId: "a2", name: "Bash", argsJson: JSON.stringify({ command: "bun sum" }) }), ev("tool_result", { callId: "a2", output: "108" }), ev("assistant_message", { text: "It is 108." })];
    const { core } = mount({ kind: "coding", liveHistory: async () => ({ events: history, hasMore: false }) });
    await act(() => settle());
    await act(async () => core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", chat: {} } }));
    await act(() => settle());
    const says = () => ["3 pass", "Now the sum.", "It is 108."].map((t) => document.querySelector(".cl-conv__column")!.textContent!.includes(t));
    const press = async () => { fireEvent.keyDown(document.body, { key: "o", ctrlKey: true }); await act(() => settle()); };
    expect(says()).toEqual([false, false, true]);
    await press();
    expect(says()).toEqual([true, true, true]);
    await press();
    expect(says()).toEqual([false, false, true]);
    expect(core.calls.filter((c) => c.method === "session.organize").map((c) => (c.params as { edit: unknown }).edit)).toEqual([{ transcript: "all" }, { transcript: "short" }]);
  });

  test("how much of its work it shows is the session's own: read with it, changed by Ctrl+O and kept, and followed when it is changed elsewhere; a bot's has no such key", async () => {
    const history = [ev("user_message", { text: "go" }), ev("tool_call", { callId: "a1", name: "Bash", argsJson: JSON.stringify({ command: "bun test" }) }), ev("tool_result", { callId: "a1", output: "3 pass" }), ev("assistant_message", { text: "Now the docs." }), ev("tool_call", { callId: "a2", name: "Bash", argsJson: "{}" }), ev("tool_result", { callId: "a2", output: "" }), ev("assistant_message", { text: "Done." })];
    const liveHistory = async () => ({ events: history, hasMore: false });
    const { core } = mount({ kind: "coding", liveHistory });
    await act(() => settle());
    const text = () => document.querySelector(".cl-conv__column")!.textContent!;
    const says = () => [text().includes("3 pass"), text().includes("Now the docs.")];
    const edits = () => core.calls.filter((c) => c.method === "session.organize").map((c) => (c.params as { edit: unknown }).edit);
    const press = async (key: Record<string, unknown>, on: Element = document.body) => { fireEvent.keyDown(on, { key: "o", ctrlKey: true, ...key }); await act(() => settle()); };
    expect(says()).toEqual([false, true]);
    await press({});
    expect(says()).toEqual([true, true]);
    await press({});
    expect(says()).toEqual([false, false]);
    await press({});
    expect(says()).toEqual([false, true]);
    expect(edits()).toEqual([{ transcript: "all" }, { transcript: "short" }, { transcript: "standard" }]);
    for (const other of [{ metaKey: true }, { shiftKey: true }, { ctrlKey: false }]) await press(other);
    const terminal = document.createElement("div");
    terminal.dataset.view = "terminal";
    document.body.append(terminal);
    await press({}, terminal);
    terminal.remove();
    expect(edits()).toHaveLength(3);
    await act(async () => core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "idle", transcript: "short" } }));
    expect(says()).toEqual([false, false]);
    // A press stands until the engine has answered, whatever a working session says of itself meanwhile; a refused one leaves what the session has.
    let answer: { ok: () => void; no: () => void } | undefined;
    core.call = ((method: string) => (method === "session.organize" ? new Promise((ok, no) => (answer = { ok: () => ok({ ok: true }), no: () => no(new Error("refused")) })) : Promise.resolve(undefined))) as never;
    const working = () => act(async () => core.emit("session_changed", { session: { id: "s_alpha", kind: "coding", status: "working", transcript: "short" } }));
    await press({});
    await working();
    expect(says()).toEqual([false, true]);
    await act(async () => { answer!.ok(); await settle(); });
    expect(says()).toEqual([false, true]);
    await press({});
    await act(async () => { answer!.no(); await settle(); });
    expect(says()).toEqual([false, true]);
    cleanup();
    const bot = mount({ liveHistory });
    await act(() => settle());
    await press({});
    expect(bot.core.calls.filter((c) => c.method === "session.organize")).toEqual([]);
  });

  test("a live agent that crashed or needs to sign in reads its end word, not Done; an idle one without a failure reads Finished", async () => {
    const history = [ev("user_message", { text: "go" }), ev("turn_started"), ev("tool_call", { callId: "a1", name: "Agent", argsJson: JSON.stringify({ description: "lint" }) })];
    const { core } = mount({ liveHistory: async () => ({ events: history, hasMore: false }) });
    await act(() => settle());
    const state = () => document.querySelector('[data-result="agent"] .cl-conv-result__state')?.textContent;
    const say = async (extra: Record<string, unknown>) => {
      await act(async () => core.emit("session_changed", { session: { id: "ag1", kind: "agent", parent: "s_alpha", status: "idle", definition: "p:lint", ...extra } }));
      await act(() => settle());
    };
    await say({ failure: "crashed" });
    // The call is folded into one line while the agent runs; open it.
    await act(async () => void fireEvent.click(document.querySelector(".cl-conv-tools__summary")!));
    expect(state()).toBe("Crashed");
    await say({ failure: "sign-in" });
    expect(state()).toBe("Needs sign-in");
    await say({ status: "prompting", failure: "crashed" });
    expect(state()).toBe("Working");
    await say({});
    expect(state()).toBe("Finished");
  });

  test("message actions: the spot's data entries, drawn without a frame; a press names the entry, the session and the seq on the app's door", async () => {
    const reply = HISTORY[1]!.seq as number;
    const entries = [{ pluginId: "alpha", id: "pin", spot: "conversation.message.action", fields: { title: "Pin to her stage", icon: "assets/pin.png", call: "pinReply" }, source: "installed" as const, enabledAt: 1 }];
    const { core } = mount({ entries, action: () => ({ note: "Pinned." }) });
    await act(() => settle());
    const pin = screen.getByRole("button", { name: "Pin to her stage" });
    expect(pin.querySelector("img")?.getAttribute("src")).toBe("/_t/alpha/assets/pin.png");
    await act(async () => void fireEvent.click(pin));
    await act(() => settle());
    expect(core.calls.filter((c) => c.method === "conversation.messageAction").map((c) => c.params)).toEqual([{ entry: "alpha#pin", session: "s_alpha", seq: reply }]);
    expect(screen.getByText("Pinned.")).toBeTruthy();
  });

  test("a file on another environment: nothing is got until it is pressed; one that is off says so and changes when it is back, one deleted from the library greys", async () => {
    const shown = ev("reply_files", { files: [{ n: 1, name: "plan.pdf", kind: "file", state: "ok" }, { n: 2, name: "soil.csv", kind: "file", state: "ok" }, { n: 3, name: "old.md", kind: "file", state: "ok" }] });
    const events = [ev("user_message", { text: "go" }), ev("turn_started"), shown, ev("turn_completed", { stopReason: "end_turn" })];
    let got!: (r: object) => void;
    const { core } = mount({ kind: "coding", liveHistory: async () => ({ events, hasMore: false }), file: (p) => (p.action !== "stat" ? new Promise((r) => { got = r as never; }) : p.n === 1 ? { name: "plan.pdf", exists: true, on: "Studio" } : p.n === 2 ? { name: "soil.csv", why: "off", on: "Laptop", state: "away" } : { name: "old.md", why: "deleted", state: "deleted" }) });
    await act(() => settle());
    const chips = () => [...document.querySelectorAll<HTMLButtonElement>(".cl-conv-reply__chip")];
    expect(chips().map((c) => [c.textContent, c.disabled])).toEqual([["plan.pdf", false], ["soil.csvon Laptop, which is off", false], ["old.mddeleted from the library", true]]);
    expect(core.calls.filter((c) => c.method === "session.replyFileOpen" && (c.params as { action: string }).action !== "stat")).toEqual([]);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Get plan.pdf from Studio and open it" })));
    expect(chips()[0]!.textContent).toBe("plan.pdfgetting it");
    await act(async () => got({ name: "plan.pdf", exists: true, on: "Studio" }));
    await act(() => settle());
    expect(chips()[0]!.textContent).toBe("plan.pdf");
  });

  test("a file a coding session's conversation names: opened by its entry or its path; why it can't be now is said, one that is gone greys", async () => {
    const shown = ev("reply_files", { files: [{ n: 1, name: "chair.obj", kind: "file", state: "ok" }] });
    const events = [ev("user_message", { text: "go" }), ev("turn_started"), ev("tool_call", { callId: "r1", name: "Read", argsJson: JSON.stringify({ file_path: "/Users/me/left.txt" }) }), ev("tool_result", { callId: "r1", output: "ok" }), shown, ev("turn_completed", { stopReason: "end_turn" })];
    const away = "chair.obj is on Studio, which can't be reached now. Try again when it is back.";
    let answer: object = { name: "chair.obj", why: away };
    const { core } = mount({ kind: "coding", liveHistory: async () => ({ events, hasMore: false }), file: (p) => (p.action === "stat" ? { name: "chair.obj", exists: true } : answer) });
    await act(() => settle());
    const chip = () => screen.getByRole("button", { name: /chair\.obj/ }) as HTMLButtonElement;
    const press = async (b: HTMLElement) => { await act(async () => void fireEvent.click(b)); await act(() => settle()); };
    await press(chip());
    expect(core.calls.filter((c) => c.method === "session.replyFileOpen").map((c) => c.params)).toEqual([{ id: "s_alpha", seq: shown.seq, n: 1, action: "stat" }, { id: "s_alpha", seq: shown.seq, n: 1, action: "open" }]);
    expect([document.querySelector(".cl-conv__notice")?.textContent, chip().disabled]).toEqual([away, false]);
    answer = { name: "chair.obj", exists: false };
    await press(chip());
    expect(chip().disabled).toBe(true);
    // A tool's file, by its path.
    await press(document.querySelector<HTMLElement>(".cl-conv-tools__summary")!);
    const path = document.querySelector<HTMLElement>(".cl-conv-call__path");
    if (path !== null) await press(path);
    expect([path !== null, core.calls.at(-1)?.params]).toEqual([true, { id: "s_alpha", path: "/Users/me/left.txt", action: "open" }]);
    expect(document.querySelector(".cl-conv__notice")?.textContent).toBe("That file isn't there any more.");
  });

  test("the theme's conversation.extra.inline sets a reply's add-ons in its actions row, unless a plugin draws the reply", async () => {
    const Extra: EntryComponent = ({ entry }) => <button type="button" data-testid={entry.spot}>Pin</button>;
    const extras = [{ pluginId: "alpha", id: "pin", spot: "conversation.message.extra", component: "Extra", source: "installed" as const, enabledAt: 1 }];
    mount({ component: Extra, entries: extras, tokens: { "conversation.extra.inline": 1 } });
    await act(() => settle());
    expect(document.querySelector(".cl-conv-bot__actions [data-testid='conversation.message.extra']")).toBeTruthy();
    cleanup();
    mount({ component: Extra, entries: extras });
    await act(() => settle());
    expect(document.querySelector(".cl-conv-bot__actions [data-testid='conversation.message.extra']")).toBeNull();
  });

  test("its bot's pending card for this session is drawn in place, from the card door (never the followed stream), and goes when answered", async () => {
    const cards = { list: [] as CardMeta[], listeners: new Set<() => void>() };
    const tell = () => act(() => { for (const l of cards.listeners) l(); });
    mount({ cards });
    await act(() => settle());
    expect(document.querySelector(".cl-conv-approval")).toBeNull();
    // A tool card for this session, and one for another session and one with none: only this session's draws.
    cards.list = [
      card("card_here", { kind: "tool", session: "s_alpha", bot: "alpha", issuedAt: 5_000 }),
      card("card_other", { kind: "tool", session: "s_other", bot: "alpha" }),
      card("card_ok", { kind: "plugin-ok" }),
    ];
    tell();
    await act(() => settle());
    const placed = [...document.querySelectorAll("[data-moss-card]")].map((e) => (e as HTMLElement).dataset.mossCard);
    expect(placed).toEqual(["card_here"]);
    const unit = document.querySelector<HTMLElement>('.cl-conv__unit[data-unit="approval"]')!;
    expect(unit.hasAttribute("data-pending")).toBe(true);
    expect(unit.querySelector(".cl-conv-approval [data-moss-sealed='button:approve']")).toBeTruthy();
    expect(unit.querySelector(".cl-conv-approval [data-moss-sealed='button:deny']")).toBeTruthy();
    // Answered (anywhere): it leaves the list, and its cell goes.
    cards.list = [];
    tell();
    await act(() => settle());
    expect(document.querySelector(".cl-conv-approval")).toBeNull();
  });

  test("a card that waits comes with its conversation, never alone before it is read", async () => {
    let read!: (page: { events: CoreEvent[]; hasMore: boolean }) => void;
    const cards = { list: [card("card_waits", { kind: "tool", session: "s_alpha", bot: "alpha", issuedAt: 5_000 })] as CardMeta[], listeners: new Set<() => void>() };
    mount({ cards, liveHistory: () => new Promise((r) => { read = r as typeof read; }) });
    await act(() => settle());
    act(() => { for (const l of cards.listeners) l(); });
    await act(() => settle());
    expect(document.querySelector(".cl-conv-approval")).toBeNull();
    await act(async () => { read({ events: HISTORY, hasMore: false }); await settle(); });
    expect(document.querySelector(".cl-conv-approval")).toBeTruthy();
    expect(document.querySelectorAll(".cl-conv__unit").length).toBeGreaterThan(1);
  });

  test("a note on a card reaches the agent as the person's message, or they are told it didn't, with their words and a way to send them", async () => {
    const cards = { list: [] as CardMeta[], listeners: new Set<() => void>() };
    const tell = () => act(() => { for (const l of cards.listeners) l(); });
    const sent: unknown[] = [];
    let refuses = true;
    const { push } = mount({ cards, kind: "coding", props: { sessionKind: "coding" }, userSend: async (to, message) => { if (refuses) throw new Error("no"); sent.push([to, message.text]); } });
    await act(() => settle());
    const asks = async (id: string, issuedAt: number, words: string) => {
      cards.list = [card(id, { kind: "tool", session: "s_alpha", issuedAt })];
      tell();
      await act(() => settle());
      fireEvent.click(screen.getByRole("button", { name: "Add note" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Note for the agent" }), { target: { value: words } });
    };
    const over = async () => { cards.list = []; tell(); await act(() => new Promise((r) => setTimeout(r, NOTE_GRACE_MS + 50))); };
    const told = () => document.querySelector("[data-left-note]");

    // It went: the person's message stands in the conversation, and nothing more is said.
    await asks("card_went", 5_000, "Leave the tests alone ");
    act(() => push(ev("user_message", { text: "Leave the tests alone", ts: 5_500 })));
    await over();
    expect(told()).toBeNull();

    // The same words said before the card was asked are not this card's note: it was answered in another place, and the words stayed here.
    await asks("card_left", 6_000, "Leave the tests alone");
    expect(told()).toBeNull();
    await over();
    expect(told()!.textContent).toContain("The agent didn't get your note. Send it now?");
    expect(told()!.closest(".cl-conv__stack")).not.toBeNull(); // where its card stood
    expect(told()!.querySelector(".cl-conv-left-note__words")!.textContent).toBe("Leave the tests alone");
    // A refused send keeps them; one that went ends the notice.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); await settle(); });
    expect(told()).not.toBeNull();
    refuses = false;
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); await settle(); });
    expect(sent).toEqual([[{ session: "s_alpha" }, "Leave the tests alone"]]);
    expect(told()).toBeNull();

    // Taken back before the answer, and left out by choice: nothing is said, and the choice ends it.
    await asks("card_back", 7_000, "Never mind");
    // Escape that only cancels a word's conversion keeps the note.
    const noteBox = screen.getByRole("textbox", { name: "Note for the agent" }) as HTMLTextAreaElement;
    const noted = noteBox.value;
    fireEvent.keyDown(noteBox, { key: "Escape", isComposing: true });
    expect([screen.queryByRole("textbox", { name: "Note for the agent" }) === noteBox, noteBox.value, noted !== ""]).toEqual([true, noted, true]);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Note for the agent" }), { key: "Escape" });
    await over();
    expect(told()).toBeNull();
    await asks("card_leave", 8_000, "Only the first one");
    await over();
    fireEvent.click(screen.getByRole("button", { name: "Don't send" }));
    expect([told(), sent.length]).toEqual([null, 1]);
  }, 20_000);

  test("a note the person began is in its card again when they come back to the session", async () => {
    const cards = { list: [card("card_kept", { kind: "tool", session: "s_alpha", issuedAt: 9_000 })], listeners: new Set<() => void>() };
    mount({ cards, kind: "coding", props: { sessionKind: "coding" } });
    await act(() => settle());
    fireEvent.click(screen.getByRole("button", { name: "Add note" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note for the agent" }), { target: { value: "On the test branch" } });
    cleanup();
    mount({ cards, kind: "coding", props: { sessionKind: "coding" } });
    await act(() => settle());
    const field = screen.getByRole("textbox", { name: "Note for the agent" }) as HTMLTextAreaElement;
    expect(field.value).toBe("On the test branch");
    fireEvent.keyDown(field, { key: "Escape" });
  });

  test("the empty state only once the transcript is read and has nothing: never while it is merely not read yet", async () => {
    // A tab drawn again (her tab, back from another page): the history hasn't answered yet, so nothing says "the start".
    let answer: (page: { events: CoreEvent[]; hasMore: boolean }) => void = () => undefined;
    mount({ liveHistory: () => new Promise((r) => (answer = r)) });
    await act(() => settle());
    expect(screen.queryByText("This is the start of your conversation with Alpha.")).toBeNull();
    await act(async () => answer({ events: HISTORY, hasMore: false }));
    await act(() => settle());
    expect(screen.getByText("Hello there")).toBeTruthy();
    expect(screen.queryByText("This is the start of your conversation with Alpha.")).toBeNull();
    cleanup();
    // A session read and empty: now it says so.
    mount({ liveHistory: async () => ({ events: [], hasMore: false }) });
    await act(() => settle());
    expect(screen.getByText("This is the start of your conversation with Alpha.")).toBeTruthy();
    cleanup();
    // A read that fails says it too (nothing to wait for).
    mount({ liveHistory: async () => { throw new Error("gone"); } });
    await act(() => settle());
    expect(screen.getByText("This is the start of your conversation with Alpha.")).toBeTruthy();
  });

  test("reads the history, then follows what comes next", async () => {
    const { push } = mount();
    await act(() => settle());
    expect(screen.getByText("Hello there")).toBeTruthy();
    expect(screen.getByText("Hi! What can I do?")).toBeTruthy();
    await act(async () => {
      push(ev("user_message", { text: "One more thing" }));
      await Bun.sleep(40); // the frame the followed events wait for
    });
    expect(screen.getByText("One more thing")).toBeTruthy();
  });

  test("what is written after the history is read and before the stream is open is shown: the stream goes on from the history's last event", async () => {
    // The log as the engine holds it, and a stream that opens a moment late: it gives what came after the number it was asked from, then what comes.
    const log = [ev("user_message", { text: "Say hello" }), ev("turn_started")];
    const asked: unknown[] = [];
    mount({
      liveHistory: async () => ({ events: [...log], hasMore: false }),
      follow: (_s, l, o) => {
        asked.push(o);
        log.push(ev("assistant_message", { text: "Hello from the gap" }), ev("turn_completed", { stopReason: "end_turn" }));
        for (const e of log) if (o?.since !== undefined && (e.seq as number) > o.since) l(e as never);
        return () => undefined;
      },
    });
    await act(async () => { await settle(); await Bun.sleep(40); });
    expect(asked).toEqual([{ since: log[1]!.seq }]);
    expect(screen.getByText("Hello from the gap")).toBeTruthy();
    expect(document.body.textContent).not.toContain("thinking");
    expect(screen.getAllByText("Say hello").length).toBe(1);
  });

  test("where the stream goes on from: the log's own last number, never one a set-aside event is shown under; a history that can't be read still leaves the stream", async () => {
    expect([followedFrom([]), followedFrom([{ seq: 3 }, { seq: 2 ** 50 + 7 }]), followedFrom([{ seq: 4 }, {}, { seq: 9 }])]).toEqual([-1, 3, 9]);
    const asked: unknown[][] = [];
    mount({ liveHistory: async () => { throw new Error("not now"); }, follow: (...args) => { asked.push(args.slice(2)); return () => undefined; } });
    await act(() => settle());
    expect(asked).toEqual([[]]);
  });

  test("a streamed reply's words come in once a frame: one draw of the transcript per frame, however many words came", async () => {
    let draws = 0;
    const Counting: EntryComponent = ({ props }) => {
      draws++;
      return <p data-testid="bot">{(props.item as { text: string }).text}</p>;
    };
    const { push } = mount({ component: Counting, entries: [{ pluginId: "count", id: "bot", spot: "conversation.message", key: "bot", component: "Counting", source: "installed", enabledAt: 1 }] });
    await act(() => settle());
    await act(async () => {
      push(ev("turn_started"));
      await Bun.sleep(40);
    });
    const before = draws;
    // Words as they come, each in its own task: nothing is drawn until the frame, then the reply once with all of them.
    for (let i = 0; i < 50; i++) act(() => push(ev("assistant_delta", { delta: `w${i} ` })));
    expect(draws).toBe(before);
    expect(screen.queryAllByTestId("bot").some((el) => el.textContent?.includes("w0"))).toBe(false);
    await act(async () => {
      await Bun.sleep(40);
    });
    expect(screen.getAllByTestId("bot").some((el) => el.textContent?.includes("w49"))).toBe(true);
    expect(draws - before).toBeLessThanOrEqual(2);
  });

  test("a plugin that fills a message kind draws it; the extras spot adds under each message", async () => {
    const Loud: EntryComponent = ({ props, entry }) => <p data-testid={entry.spot}>{entry.spot === "conversation.message" ? `LOUD ${(props.item as { text: string }).text}` : "extra"}</p>;
    mount({
      component: Loud,
      entries: [
        { pluginId: "loud", id: "user", spot: "conversation.message", key: "user", component: "Loud", source: "installed", enabledAt: 1 },
        { pluginId: "extra", id: "x", spot: "conversation.message.extra", component: "Loud", source: "installed", enabledAt: 1 },
      ],
    });
    await act(() => settle());
    expect(screen.getByTestId("conversation.message").textContent).toBe("LOUD Hello there");
    expect(screen.getByText("Hi! What can I do?")).toBeTruthy();
    expect(screen.getAllByTestId("conversation.message.extra").length).toBeGreaterThan(0);
  });

  const mountWith = (kind: string | Promise<never>, props: Record<string, unknown>) => mount({ kind, props });

  /** The kind each inner spot (a message, its add-ons, a tool's result) was asked for: the hint the part gave the core. */
  const kindsAsked = () => bridgeCalls("resolve").filter((c) => ["conversation.message", "conversation.message.extra", "tool.result"].includes(String(c.args[0]))).map((c) => `${String(c.args[0])}:${(c.args[2] as { session?: string } | undefined)?.session ?? "none"}`);

  test("the kind its inner spots read as comes from the session itself, never from the part that placed the conversation: a code session's spots are asked as coding, a bot's as bot", async () => {
    // A placing part says what it likes in its props (`sessionKind`): it is not read.
    const lie = { sessionKind: "bot", kind: "bot" };
    for (const [kind, want] of [["coding", "coding"], ["agent", "agent"], ["bot", "bot"], ["side-thread", "side-thread"]] as const) {
      cleanup();
      mountWith(kind, lie);
      await act(() => settle());
      const asked = kindsAsked();
      expect(asked.length).toBeGreaterThan(0);
      expect([...new Set(asked.map((a) => a.split(":")[1]))]).toEqual([want]);
    }
  });

  test("until the session's kind is known no inner spot is asked, and one the core can't tell the kind of draws none; an archived session's spots are asked as archived (both reads)", async () => {
    mountWith(new Promise<never>(() => undefined), {});
    await act(() => settle());
    expect(kindsAsked()).toEqual([]);
    expect(screen.getByText("Hi! What can I do?")).toBeTruthy();
    cleanup();
    mount({ archived: true });
    await act(() => settle());
    const asked = kindsAsked();
    expect(asked.length).toBeGreaterThan(0);
    expect([...new Set(asked.map((a) => a.split(":")[1]))]).toEqual(["archived"]);
  });

  test("archived: reads the old session from the core, and its approvals read as notes", async () => {
    const { core } = mount({ archived: true });
    await act(() => settle());
    expect(core.calls).toEqual([{ method: "archive.history", params: { id: "s_alpha", limit: 500 } }]);
    expect(screen.getByText("From the old app")).toBeTruthy();
    expect(screen.getByText("Asked to use Bash")).toBeTruthy();
    expect(screen.queryByText("Hello there")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show later messages" })).toBeNull();
  });

  /** An old session of three pages, read forward by `archive.history`'s cursor. */
  const PAGES: Record<string, { events: CoreEvent[]; cursor?: string }> = {
    start: { events: [ev("user_message", { text: "Page one asks" }), ev("assistant_message", { text: "Page one answers" })], cursor: "p2" },
    p2: { events: [ev("user_message", { text: "Page two asks" }), ev("assistant_message", { text: "Page two answers" })], cursor: "p3" },
    p3: { events: [ev("user_message", { text: "Page three asks" }), ev("assistant_message", { text: "The end" })] },
  };
  const paged = ({ cursor }: { cursor?: string }) => PAGES[cursor ?? "start"]!;
  const cursors = (core: { calls: { method: string; params: unknown }[] }) => core.calls.map((c) => (c.params as { cursor?: string }).cursor ?? "start");

  test("archived: a short session's pages are read through to its end, by the cursor", async () => {
    const { core } = mount({ archived: true, history: paged });
    await act(() => settle());
    await act(() => settle());
    expect(cursors(core)).toEqual(["start", "p2", "p3"]);
    for (const text of ["Page one asks", "Page two answers", "The end"]) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show later messages" })).toBeNull();
  });

  test("archived: however soon a page is drawn after it came, the next one is asked for", async () => {
    // The drawing falls a step later each time: before, between and after what the entry does with the page.
    for (let steps = 0; steps < 24; steps++) {
      let came = () => {};
      const { core } = mount({ archived: true, history: (p) => (p.cursor === undefined ? new Promise((ok) => (came = () => ok(paged(p)))) : paged(p)) as never });
      await act(async () => {
        came();
        for (let i = 0; i < steps; i++) await undefined;
      });
      await act(() => settle());
      expect([steps, ...cursors(core)]).toEqual([steps, "start", "p2", "p3"]);
      cleanup();
    }
  });

  test("archived: a long session opens at its start and reads the next page as the reader nears the end", async () => {
    // A tall transcript in a short view, growing by a page's height with each page read: nothing more is read until
    // the reader scrolls down.
    let pages = 0;
    const metrics = { scrollTop: 0, get scrollHeight() { return 5_000 * Math.max(1, pages); }, clientHeight: 500 };
    const saved = (["scrollTop", "scrollHeight", "clientHeight"] as const).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k) ?? Object.getOwnPropertyDescriptor(Element.prototype, k)] as const);
    for (const k of ["scrollTop", "scrollHeight", "clientHeight"] as const) {
      Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => metrics[k], set: (v: number) => { if (k === "scrollTop") metrics.scrollTop = v; } });
    }
    try {
      const { core } = mount({ archived: true, history: (p) => ((pages += 1), paged(p)) });
      await act(() => settle());
      expect(cursors(core)).toEqual(["start"]);
      expect(screen.getByText("Page one asks")).toBeTruthy();
      expect(screen.queryByText("Page two asks")).toBeNull();
      // Scrolled near the end: the next page.
      metrics.scrollTop = 4_200;
      fireEvent.scroll(screen.getByRole("log"));
      await act(() => settle());
      expect(cursors(core)).toEqual(["start", "p2"]);
      expect(screen.getByText("Page two asks")).toBeTruthy();
      // From the keyboard: the button at the end reads the last one.
      metrics.scrollTop = 0;
      fireEvent.click(screen.getByRole("button", { name: "Show later messages" }));
      await act(() => settle());
      expect(cursors(core)).toEqual(["start", "p2", "p3"]);
      expect(screen.getByText("The end")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Show later messages" })).toBeNull();
    } finally {
      for (const [k, d] of saved) {
        if (d) Object.defineProperty(HTMLElement.prototype, k, d);
        else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[k];
      }
    }
  });
});

describe("a reply's own ways on", () => {
  const WORDS = "Oak, because it lasts.";
  const events = (running = false) => {
    seq = 0;
    return [ev("user_message", { text: "Which wood?" }), ev("turn_started"), ev("assistant_message", { text: WORDS }), ev("turn_completed", { stopReason: "end_turn" }),
      ...(running ? [ev("user_message", { text: "And the legs?" }), ev("turn_started"), ev("assistant_message", { text: "Ash." }), ev("tool_call", { callId: "c1", name: "Bash", argsJson: "{}" }), ev("assistant_message", { text: "Ash again." })] : [])];
  };
  async function draw(props: Record<string, unknown>, o: { running?: boolean; refuse?: string } = {}) {
    const sent: unknown[] = [];
    const api = fakeApi({ sessions: { history: async () => ({ events: events(o.running), hasMore: false }), follow: () => () => undefined, list: async () => [], get: async () => ({ id: "side", kind: "coding" }), watch: () => () => undefined } as unknown as PluginApi["sessions"] });
    const runtime = runtimeWith({ api: () => api, core: () => fakeCore({}), sessionKind: () => "coding", userSend: () => (to: unknown, message: unknown) => { sent.push([to, message]); if (o.refuse !== undefined) throw new Error(o.refuse); } } as never);
    render(<TestLayer runtime={runtime}><ConversationEntry props={{ bot: { id: "b", name: "MOSS" }, session: "side", ...props } as never} /></TestLayer>);
    await act(() => settle(20));
    return sent;
  }
  const names = () => [...document.querySelectorAll("[data-beside]")].map((b) => b.getAttribute("aria-label"));

  test("a side chat about it and a new session from it, by its words and its place; neither where the shell gives none", async () => {
    const did: unknown[] = [];
    await draw({ onSideChat: (about: string) => did.push(about), onBranch: (at: number) => did.push(at), branchFrom: "answer" });
    expect(names()).toEqual(["Go on from here in a new session", "Ask about this in a side chat"]);
    for (const b of document.querySelectorAll<HTMLElement>("[data-beside]")) fireEvent.click(b);
    expect(did).toEqual([3, WORDS]);
    cleanup();
    await draw({});
    expect(names()).toEqual([]);
  });

  test("while a turn runs only the finished answers can be gone on from; an agent that goes on from its last answer offers that one", async () => {
    const branches = () => document.querySelectorAll('[data-beside="branch"]').length;
    await draw({ onBranch: () => {}, branchFrom: "answer" }, { running: true });
    expect(branches()).toBe(1);
    cleanup();
    await draw({ onBranch: () => {}, branchFrom: "end" }, { running: true });
    expect(branches()).toBe(0);
    cleanup();
    await draw({ onBranch: () => {}, branchFrom: "end" });
    expect(branches()).toBe(1);
  });

  test("a reply the turn went on after isn't offered, a message folded in under it or not: a new session goes on from a turn's last words", async () => {
    const did: unknown[] = [];
    seq = 0;
    // The person wrote while it answered; the turn took the message, worked and said more.
    const folded = [ev("user_message", { text: "Which wood?" }), ev("turn_started"), ev("assistant_message", { text: WORDS }), ev("user_message", { text: "And the legs?" }),
      ev("tool_call", { callId: "c1", name: "Bash", argsJson: "{}" }), ev("tool_result", { callId: "c1", output: "", isError: false }), ev("assistant_message", { text: "Ash." }), ev("turn_completed", { stopReason: "end_turn" })];
    const api = fakeApi({ sessions: { history: async () => ({ events: folded, hasMore: false }), follow: () => () => undefined, list: async () => [], get: async () => ({ id: "side", kind: "coding" }) } } as never);
    render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => fakeCore({}), sessionKind: () => "coding" })}><ConversationEntry props={{ bot: { id: "b", name: "MOSS" }, session: "side", onBranch: (at: number) => did.push(at), branchFrom: "answer" } as never} /></TestLayer>);
    await act(() => settle(20));
    for (const b of document.querySelectorAll<HTMLElement>('[data-beside="branch"]')) fireEvent.click(b);
    expect(did).toEqual([7]);
  });

  test("in a side chat a press sends the answer to the main conversation as the person's message; a no says why", async () => {
    const sent = await draw({ sendOnTo: "main" });
    expect(sent).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send to the main conversation" })); await settle(20); });
    expect(sent).toEqual([[{ session: "main" }, { text: WORDS }]]);
    expect(screen.getByRole("button", { name: "Sent to the main conversation" })).toBeTruthy();
    cleanup();
    await draw({ sendOnTo: "main" }, { refuse: "not sent: the engine said: Laptop is off." });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send to the main conversation" })); await settle(20); });
    expect(document.querySelector(".cl-conv-bot__note")?.textContent).toBe("Laptop is off.");
  });

  test("words marked in a side chat can be sent alone", async () => {
    const sent = await draw({ sendOnTo: "main" });
    const words = [...document.querySelectorAll(".cl-conv-md p")].at(-1)!.firstChild!;
    await act(async () => {
      const range = document.createRange();
      range.setStart(words, 0);
      range.setEnd(words, 3);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      await settle(5);
    });
    await act(async () => { fireEvent.click(document.querySelector(".cl-conv-marked button")!); await settle(20); });
    expect(sent).toEqual([[{ session: "main" }, { text: "Oak" }]]);
    getSelection()!.removeAllRanges();
  });
});

test("an agent at work in the background is one agent, not also a command", () => {
  const agent = (state: string) => ({ id: state, name: "Check the texts", state, startedAt: 1 });
  const beside = (tasks: number, ...states: string[]) => besideIt({ waiting: { tasks, children: 0 }, subagents: states.map(agent) } as never);
  expect(beside(2, "running", "running")).toEqual({ agents: 2, commands: 0 });
  expect(beside(3, "running", "running", "done")).toEqual({ agents: 2, commands: 1 });
  expect(beside(1, "done")).toEqual({ agents: 0, commands: 1 });
  // One it waits for in the turn itself is no task.
  expect(beside(0, "running")).toEqual({ agents: 1, commands: 0 });
  expect(besideIt({} as never)).toEqual({ agents: 0, commands: 0 });
});
