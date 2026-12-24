// A tab that goes from one session to another tells its parts of the next one at once, from the window's list, while its own read is on its way.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { Spot } from "@waifucave/moss-plugin-sdk/ui";
import { catalogSpot, fakeApi, fakeCore, runtimeWith, settle, TestLayer, type TestEntry } from "@waifucave/moss-plugin-sdk/ui/testing";
import { KnownSessions } from "../client/data";
import type { EntryComponent } from "../client/local";
import { AgentTab } from "../client/Tabs";

afterEach(cleanup);

const s = (id: string, extra: Partial<SessionView>): SessionView => ({ id, kind: "coding", computer: "Studio", status: "idle", startedAt: 1, updatedAt: 1, ...extra }) as SessionView;

test("the next session's kind and agent stand in the box from the first drawing", async () => {
  const one = s("one", { backend: "codex", status: "prompting" }), two = s("two", { backend: "moss-code" });
  let answer!: () => void;
  const busy = new Promise<void>((done) => { answer = done; });
  const api = fakeApi({ sessions: { list: async () => [one, two], get: async (id: string) => { if (id === "two") await busy; return id === "one" ? one : two; }, watch: () => () => undefined } } as never);
  const core = fakeCore({ "agent.backends": () => ({ backends: [{ id: "codex", name: "Codex", computers: [] }, { id: "moss-code", name: "MOSS", computers: [] }] }) });
  const told: string[] = [];
  const Composer: EntryComponent = ({ props }) => { told.push(`${props.session} ${props.bot.name}`); return null; };
  const parts: Record<string, EntryComponent> = { AgentTab: AgentTab as EntryComponent, Composer, Conversation: () => null };
  const entry = (spot: string, component: string, extra: object = {}) => ({ pluginId: "moss/shell", id: component, spot, component, source: "bundled", enabledAt: 0, ...extra }) as unknown as TestEntry;
  const runtime = runtimeWith({ api: () => api, core: () => core, entries: [entry("main", "AgentTab", { key: "agent" }), entry("composer", "Composer"), entry("conversation", "Conversation")], component: (_p, name) => parts[name], spot: catalogSpot });
  const drawn = (session: string) => <KnownSessions.Provider value={[one, two]}><TestLayer runtime={runtime}><Spot name="main" spotKey="agent" props={{ route: "agent", params: { session }, navigate: () => undefined }} /></TestLayer></KnownSessions.Provider>;
  const { rerender } = render(drawn("one"));
  await act(() => settle(8));
  expect(told.at(-1)).toBe("one Codex");
  told.length = 0;
  await act(async () => { rerender(drawn("two")); await settle(8); });
  expect(new Set(told)).toEqual(new Set(["two MOSS"]));
  expect(document.querySelector<HTMLElement>(".cl-agent-tab")!.dataset.status).toBe("idle");
  await act(async () => { answer(); await settle(8); });
  expect(told.at(-1)).toBe("two MOSS");
});
