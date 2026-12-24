// Where a session stands in the person's list is one rule: the engine's (it refuses a round by it) and the sidebar's, whose bundle carries no protocol code.
import { expect, test } from "bun:test";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { standsUnder } from "../../../packages/protocol/src/session-graph";
import { cameFrom } from "../../../plugins/moss/plugins/sidebar/client/nest";

test("the sidebar puts a session where the engine says it stands", () => {
  const s = (more: Partial<SessionView>): SessionView => ({ id: "s_one", kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, ...more });
  const from = { branchOf: "s_branch", parent: "s_parent", startedBy: { kind: "session", session: "s_starter" } } as const;
  const cases: [SessionView, string | undefined][] = [
    [s({}), undefined], [s({ startedBy: { kind: "user" } }), undefined], [s({ startedBy: from.startedBy }), "s_starter"], [s({ parent: from.parent, startedBy: from.startedBy }), "s_parent"],
    [s(from), "s_branch"], [s({ ...from, under: "s_other" }), "s_other"], [s({ ...from, under: null }), undefined],
  ];
  for (const [view, at] of cases) expect([cameFrom(view), standsUnder(view as never) as string | undefined]).toEqual([at, at]);
});
