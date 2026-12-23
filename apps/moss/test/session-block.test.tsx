// The block with which a bot points to coding sessions: one or several, what stands in it, and one that is gone or out of reach.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, describe, expect, test } from "bun:test";
import type { CodingSessionNow, MossBridge } from "../src/shared/view";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, render } = await import("@testing-library/react");
const { createElement: h, Fragment } = await import("react");
const { parseBasicReply } = await import("../src/shared/basic-reply");
const { SessionBlock } = await import("../src/window/conversation/SessionBlock");
const { sessionWord } = await import("../src/main/engine");

const read = (part: unknown) => { const r = parseBasicReply(JSON.stringify(part)); return r?.type === "session" ? r.items.map((s) => `${s.id}:${s.title}`) : undefined; };

describe("the block's form", () => {
  test("one session, as ever; several with `more` after the first; a plain list; each once", () => {
    expect(read({ type: "session", id: "c1", title: "Settings" })).toEqual(["c1:Settings"]);
    expect(read({ type: "session", id: "c1", title: "Settings", more: [{ id: "c2", title: "Site" }, { id: "c1", title: "Again" }] })).toEqual(["c1:Settings", "c2:Site"]);
    expect(read({ type: "session", items: [{ id: "c1", title: "Settings" }, { id: "c2", title: "Site" }] })).toEqual(["c1:Settings", "c2:Site"]);
  });
  test("what isn't a session is not drawn", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, title: "x" }));
    for (const part of [{ type: "session" }, { type: "session", id: "a b", title: "x" }, { type: "session", id: "c1", title: "x", more: "c2" }, { type: "session", id: "c1", title: "x", more: [{ id: "c2" }] }, { type: "session", items: [] }, { type: "session", items: many }]) expect(read(part)).toBeUndefined();
  });
});

test("a session's state is one word, and nothing where there is nothing to say", () => {
  const word = (status: string, more = {}) => sessionWord({ status, ...more } as never);
  expect(["prompting", "idle", "failed", "stopped", "ready"].map((s) => word(s))).toEqual(["Running", "Done", "Failed", "Stopped", undefined]);
  expect(word("idle", { waiting: { tasks: 1, children: 0 } })).toBe("Waiting");
  expect(word("prompting", { needsYou: { cards: 0, questions: 1 } })).toBe("Needs you");
});

describe("the blocks", () => {
  const codex = { id: "codex", name: "Codex", color: "#484FF6" };
  async function draw(answer: CodingSessionNow[] | undefined, open = true) {
    const asked: string[][] = [], opened: string[] = [];
    (window as unknown as { moss: Partial<MossBridge> }).moss = {
      codingSessions: async (ids) => { asked.push([...ids]); return answer; }, openCodingSession: async (id) => { opened.push(id); return open; },
    };
    const r = render(h(Fragment, null, h(SessionBlock, { session: { id: "c1", title: "Settings" } }), h(SessionBlock, { session: { id: "agent_9", title: "Site" } })));
    const words = () => [...r.container.querySelectorAll(".basic-session__words")].map((w) => [w.firstChild!.textContent, w.querySelector("small")!.textContent]);
    const before = words();
    await act(async () => { await new Promise((res) => setTimeout(res, 20)); });
    const press = async (n: number) => act(async () => {
      const e = new MouseEvent("click", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "isTrusted", { value: true });
      r.container.querySelectorAll(".basic-session")[n]!.dispatchEvent(e);
      await new Promise((res) => setTimeout(res, 20));
    });
    return { r, asked, opened, before, words, press };
  }

  test("the agent's mark, the session's own name, where it runs and what it does; never the id, and nothing before it is known", async () => {
    const { r, asked, opened, before, words, press } = await draw([{ id: "c1", title: "Move the settings page", computer: "Studio", state: "Running", agent: codex }, { id: "agent_9", computer: "Beta" }]);
    expect(before).toEqual([["Settings", ""], ["Site", ""]]);
    expect(words()).toEqual([["Move the settings page", "Studio · Running"], ["Site", "Beta"]]);
    expect(r.container.querySelectorAll("[data-agent-mark]")).toHaveLength(1);
    expect(r.container.textContent).not.toContain("agent_9");
    expect(asked).toEqual([["c1", "agent_9"]]);
    await press(1);
    expect(opened).toEqual(["agent_9"]);
    r.unmount();
  });

  test("one that is gone says so in its row, and all do when the engine doesn't answer", async () => {
    const gone = await draw([{ id: "c1", computer: "Studio", state: "Done" }]);
    expect(gone.words()).toEqual([["Settings", "Studio · Done"], ["Site", "This session can’t be found."]]);
    gone.r.unmount();
    const off = await draw(undefined);
    expect(off.words().map((w) => w[1])).toEqual(["Can’t be reached right now.", "Can’t be reached right now."]);
    off.r.unmount();
  });

  test("a press that opens nothing is told in the row", async () => {
    const { r, words, press } = await draw([{ id: "c1", computer: "Studio" }], false);
    await press(0);
    expect(words()[0]).toEqual(["Settings", "Couldn’t open it. Try again."]);
    r.unmount();
  });
});
