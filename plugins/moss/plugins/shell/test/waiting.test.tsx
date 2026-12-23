import "./setup";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { card, fakeApprovals, runtimeWith, sealedTextOf, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { useApprovals } from "@waifucave/moss-plugin-sdk/ui";
import { S } from "../client/strings";
import { TOKENS, cssVariable } from "../client/tokens";
import { Waiting, waitingSessions, type WaitingSession } from "../client/Waiting";
import { COLOR_LITERAL, frameUnsafeRules, parseCss, positionedRules } from "./css";

afterEach(cleanup);

const CHOICES: CardMeta["options"] = [{ id: "once", kind: "approve" }, { id: "always", kind: "approve", remember: "always" }, { id: "no", kind: "deny" }];
const ask = (id: string, session: string, more: Partial<CardMeta> = {}) => card(id, { kind: "tool", session, issuedAt: 10, options: CHOICES, ...more });

describe("which sessions wait", () => {
  const row = (id: string, more: object = {}) => ({ id, title: `Session ${id}`, kind: "coding", ...more });
  test("a coding session with a request or a question, never one on show, an archived one or a bot; the oldest request first", () => {
    const got = waitingSessions(
      [row("a"), row("b", { needsYou: { cards: 0, questions: 1 } }), row("c"), row("d"), row("e", { archived: true }), row("f", { kind: "bot" }), row("g", { title: " " })],
      [ask("1", "c", { issuedAt: 30 }), ask("2", "a", { issuedAt: 20 }), ask("3", "d"), ask("4", "e"), ask("5", "f"), ask("6", "g", { issuedAt: 40 })],
      new Set(["d"]),
    );
    expect(got.map((s) => [s.id, s.title, s.cards.length, s.questions])).toEqual([["a", "Session a", 1, 0], ["c", "Session c", 1, 0], ["g", S.untitled, 1, 0], ["b", "Session b", 0, 1]]);
  });
});

// As in the window: the part that draws the line hears the cards itself, so a line is there only once its cards are known, and its request then
// opens inside the press. (A card's id is one of a kind over all the files of a run, too: one that was answered is never drawn again.)
describe("the line", () => {
  async function mount(first: WaitingSession[]) {
    const approvals = fakeApprovals();
    approvals.set(first.flatMap((s) => [...s.cards]));
    const went: string[] = [];
    let give!: (s: WaitingSession[]) => void;
    const runtime = runtimeWith({ approvals, sealedText: (id, element) => `${id} ${element}` });
    function Page() {
      const [sessions, set] = useState(first);
      const [open, onOpen] = useState<string | undefined>();
      give = set;
      const { cards } = useApprovals();
      const known = sessions.filter((s) => s.cards.every((c) => cards.some((k) => k.id === c.id)));
      return <><button type="button">Elsewhere</button><Waiting sessions={known} open={open} onOpen={onOpen} onSession={(id) => went.push(id)} /></>;
    }
    render(<TestLayer runtime={runtime}><Page /></TestLayer>);
    const lines = (n: number) => waitFor(() => expect(document.querySelectorAll(".cl-waiting__one")).toHaveLength(n));
    await lines(first.length);
    return { went, give: async (s: WaitingSession[]) => { act(() => { approvals.set(s.flatMap((x) => [...x.cards])); give(s); }); await lines(s.length); } };
  }
  const one = (id = "line-1", more: Partial<CardMeta> = {}): WaitingSession => ({ id: "s1", title: "Rate limiter", cards: [ask(id, "s1", more)], questions: 0 });
  const sealed = () => [...document.querySelectorAll("[data-moss-sealed]")].map((e) => e.getAttribute("data-moss-sealed"));
  const drawn = () => [...document.querySelectorAll("[data-moss-card]")].map((e) => e.getAttribute("data-moss-card"));
  /** The request's buttons: each is a page of the app's own, there once the app has made it. */
  const buttons = (...names: string[]) => waitFor(() => expect(sealed().filter((n) => n!.startsWith("button:"))).toEqual(names.map((n) => `button:${n}`)));

  test("opens the request under it with the request's own choices, the one-time yes last, and a way to the session", async () => {
    const { went } = await mount([one()]);
    expect(sealed()).toEqual([]);
    const button = screen.getByRole("button", { name: "Needs permission: Rate limiter" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    // Inside the press, with no waiting.
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(drawn()).toEqual(["line-1"]);
    await buttons("no", "always", "once");
    await waitFor(() => expect(sealedTextOf(document.querySelector('[data-moss-sealed="field:summary"]')!)).toBe("line-1 field:summary"));
    fireEvent.click(screen.getByRole("button", { name: "Open session" }));
    expect(went).toEqual(["s1"]);
  });

  test("answered anywhere, it is gone; the next request of the session has its own line, folded", async () => {
    const { give } = await mount([one("line-2")]);
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    expect(drawn()).toEqual(["line-2"]);
    await give([]);
    expect(screen.queryByRole("group")).toBeNull();
    await give([one("line-3")]);
    expect(screen.getByRole("button", { name: /^Needs permission/ }).getAttribute("aria-expanded")).toBe("false");
  });

  test("a press or the focus elsewhere folds it, and Escape", async () => {
    await mount([one("line-4")]);
    const button = screen.getByRole("button", { name: /^Needs permission/ });
    for (const leave of [() => fireEvent.pointerDown(screen.getByText("Elsewhere")), () => act(() => screen.getByText("Elsewhere").focus()), () => fireEvent.keyDown(document.body, { key: "Escape" })]) {
      act(() => button.focus());
      fireEvent.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(drawn()).toEqual(["line-4"]);
      leave();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(drawn()).toEqual([]);
    }
  });

  test("the cross puts this request away, not the ones after it", async () => {
    const { give } = await mount([one("line-5")]);
    fireEvent.click(screen.getByRole("button", { name: "Put away: Rate limiter" }));
    expect(screen.queryByRole("group")).toBeNull();
    await give([one("line-6")]);
    expect(screen.getByRole("button", { name: /^Needs permission/ })).toBeTruthy();
  });

  test("a question, and a request that is not a tool's call, are answered in the session: the button goes there", async () => {
    const { went } = await mount([{ id: "s2", title: "Docs", cards: [], questions: 1 }, { ...one("line-7", { kind: "plugin-ok" }), id: "s3" }]);
    fireEvent.click(screen.getByRole("button", { name: "Asks a question: Docs" }));
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    expect(went).toEqual(["s2", "s3"]);
    expect(drawn()).toEqual([]);
  });

  test("what the engine keeps behind More options is there too", async () => {
    await mount([one("line-8", { access: "app", options: [{ id: "always", kind: "approve", remember: "always" }, { id: "once", kind: "approve", more: true }, { id: "no", kind: "deny", more: true }] })]);
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    await buttons("always");
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    await buttons("always", "once", "no");
  });

  test("its sheet has no colour of its own, takes nothing out of the flow, and fades or clips nothing over a sealed frame", () => {
    const css = readFileSync(join(import.meta.dir, "../client/waiting.css"), "utf8");
    expect(parseCss(css).flatMap((r) => r.declarations).filter((d) => COLOR_LITERAL.test(d.value))).toEqual([]);
    expect(positionedRules(css)).toEqual([]);
    expect(frameUnsafeRules(css, [".cl-waiting__what"])).toEqual([]);
    const listed = new Set(TOKENS.map(cssVariable));
    expect([...css.matchAll(/var\((--moss-[a-z0-9_-]+)/g)].map((m) => m[1]!).filter((v) => !listed.has(v))).toEqual([]);
  });
});
