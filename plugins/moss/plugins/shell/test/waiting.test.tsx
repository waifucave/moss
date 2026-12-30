import "./setup";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { card, fakeApprovals, runtimeWith, sealedTextOf, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { tokenCss } from "@waifucave/moss-plugin-sdk/sealed-look";
import type { CardMeta } from "@waifucave/moss-plugin-sdk";
import { S } from "../client/strings";
import { TOKENS, cssVariable } from "../client/tokens";
import { Waiting, waitingSessions, type WaitingSession, liftedTokens } from "../client/Waiting";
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
      return <><button type="button">Elsewhere</button><Waiting sessions={sessions} open={open} onOpen={onOpen} onSession={(id) => went.push(id)} /></>;
    }
    render(<TestLayer runtime={runtime}><Page /></TestLayer>);
    await settle();
    return { went, give: (s: WaitingSession[]) => { approvals.set(s.flatMap((x) => [...x.cards])); give(s); } };
  }
  // Ids of this file alone: a card once answered is never drawn again, and the files of a run share that memory.
  const one = (id = "line-1", more: Partial<CardMeta> = {}): WaitingSession => ({ id: "s1", title: "Rate limiter", cards: [ask(id, "s1", more)], questions: 0 });
  const sealed = () => [...document.querySelectorAll("[data-moss-sealed]")].map((e) => e.getAttribute("data-moss-sealed"));

  test("a long waiting name keeps its own direction and its full title beside the action", async () => {
    const title = "مراجعة التغييرات ".repeat(20).trim();
    await mount([{ id: "s4", title, cards: [], questions: 1 }]);
    const name = document.querySelector(".cl-waiting__title")!;
    expect([name.getAttribute("dir"), name.getAttribute("title"), name.textContent]).toEqual(["auto", title, title]);
    expect(screen.getByRole("button", { name: `Asks a question: ${title}` })).toBeTruthy();
  });

  test("opens the request under it with a no and the one-time yes, and a way to the session", async () => {
    const { went } = await mount([one()]);
    expect(sealed()).toEqual([]);
    const button = screen.getByRole("button", { name: "Needs permission: Rate limiter" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    await settle();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-moss-card]")!.getAttribute("data-moss-card")).toBe("line-1");
    expect(sealed().filter((n) => n!.startsWith("button:"))).toEqual(["button:no", "button:once"]);
    expect(sealedTextOf(document.querySelector('[data-moss-sealed="field:summary"]')!)).toBe("line-1 field:summary");
    fireEvent.click(screen.getByRole("button", { name: "Open session" }));
    expect(went).toEqual(["s1"]);
  });

  test("answered anywhere, it is gone; the next request of the session has its own line, folded", async () => {
    const { give } = await mount([one()]);
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    await settle();
    give([]);
    await settle();
    expect(screen.queryByRole("group")).toBeNull();
    give([one("line-2")]);
    await settle();
    expect(screen.getByRole("button", { name: /^Needs permission/ }).getAttribute("aria-expanded")).toBe("false");
  });

  test("a press or the focus elsewhere folds it, and Escape", async () => {
    await mount([one()]);
    const button = screen.getByRole("button", { name: /^Needs permission/ });
    for (const leave of [() => fireEvent.pointerDown(screen.getByText("Elsewhere")), () => screen.getByText("Elsewhere").focus(), () => fireEvent.keyDown(document.body, { key: "Escape" })]) {
      button.focus();
      fireEvent.click(button);
      await settle();
      expect(button.getAttribute("aria-expanded")).toBe("true");
      leave();
      await settle();
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(sealed()).toEqual([]);
    }
  });

  test("the cross puts this request away, not the ones after it", async () => {
    const { give } = await mount([one()]);
    fireEvent.click(screen.getByRole("button", { name: "Put away: Rate limiter" }));
    expect(screen.queryByRole("group")).toBeNull();
    give([one("line-2")]);
    await settle();
    expect(screen.getByRole("button", { name: /^Needs permission/ })).toBeTruthy();
  });

  test("a question, and a request that is not a tool's call, are answered in the session: the button goes there", async () => {
    const { went } = await mount([{ id: "s2", title: "Docs", cards: [], questions: 1 }, { ...one("line-3", { kind: "plugin-ok" }), id: "s3" }]);
    fireEvent.click(screen.getByRole("button", { name: "Asks a question: Docs" }));
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    expect(went).toEqual(["s2", "s3"]);
    expect(sealed()).toEqual([]);
  });

  test("what the engine keeps behind More options is there too", async () => {
    await mount([one("line-4", { access: "app", options: [{ id: "always", kind: "approve", remember: "always" }, { id: "once", kind: "approve", more: true }, { id: "no", kind: "deny", more: true }] })]);
    fireEvent.click(screen.getByRole("button", { name: /^Needs permission/ }));
    await settle();
    expect(sealed().filter((n) => n!.startsWith("button:"))).toEqual(["button:always"]);
    fireEvent.click(screen.getByRole("button", { name: "More options" }));
    await settle();
    expect(sealed().filter((n) => n!.startsWith("button:"))).toEqual(["button:always", "button:once", "button:no"]);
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

test("a request here stands on a lifted card: its command on the page's own ground, its quiet button lighter in the dark, as on the page in the light", () => {
  const dark = { "card.text": "#F2F2F2", "card.deny.background": "#3B3B3B", "color.surface": "#191919", "color.text": "#F2F2F2" };
  expect(liftedTokens(dark)).toEqual({ "card.text": "#F2F2F2", "card.deny.background": "#F2F2F229", "card.code.background": "#191919" });
  const light = { "card.text": "#1F1F1F", "card.deny.background": "#EDEDED", "color.surface": "#FFFFFF" };
  expect(liftedTokens(light)).toEqual({ "card.text": "#1F1F1F", "card.deny.background": "#EDEDED", "card.code.background": "#FFFFFF" });
  expect(tokenCss(liftedTokens(dark))).toContain("--moss-card-code-background: #191919;");
});
