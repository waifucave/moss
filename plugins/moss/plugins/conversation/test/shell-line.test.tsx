// A command an agent wrote in a block of its own: Run beside Copy, what its terminal says below, and nothing that runs without a press.
import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConversationView } from "../client/ConversationView";
import type { BotItem, RanLine } from "../client/types";

afterEach(() => cleanup());
const T = 1_700_000_000_000;
const reply = (text: string, more: Partial<BotItem> = {}): BotItem => ({ id: "m7", kind: "bot", at: T, seq: 7, text, ...more });
const INSTALL = "Then:\n\n```sh\nbun install && bun dev\n```\n";
const AT = INSTALL.indexOf("```");
const button = (name: string) => screen.queryByRole("button", { name });

function show(text: string, o: { windows?: true; more?: Partial<BotItem>; run?: (at: { seq: number; at: number }, line: string) => Promise<unknown>; ran?: RanLine[] } = {}) {
  const run = mock(o.run ?? (async () => undefined)), opened = mock((_tab: string, _type?: true) => undefined);
  let say: ((raw: string) => void) | undefined;
  const view = (ran?: RanLine[], item = reply(text, o.more)) => <ConversationView bot={{ id: "a", name: "MOSS Code" }} session="s" items={[item]} now={T} onRunLine={run} onOpenTerminal={opened} followTerminal={(_tab, on) => { say = on; return () => { say = undefined; }; }} environment="Studio" {...(o.windows ? { windowsThere: true } : {})} {...(ran === undefined ? {} : { ran })} />;
  const { rerender, container } = render(view(o.ran));
  return { run, opened, container, now: (ran: RanLine[], item?: BotItem) => rerender(view(ran, item)), say: (raw: string) => act(() => say!(raw)) };
}

test("a line of shell has Run beside Copy; the press runs that line, once, and only the press", async () => {
  let done!: () => void;
  const w = show(INSTALL, { run: () => new Promise<void>((r) => { done = r; }) });
  expect(button("Copy code")).not.toBeNull();
  w.now([], reply(INSTALL));
  expect(w.run).not.toHaveBeenCalled();
  fireEvent.click(button("Run in the terminal")!);
  fireEvent.click(button("Running")!);
  expect(w.run.mock.calls).toEqual([[{ seq: 7, at: AT }, "bun install && bun dev"]]);
  w.now([{ id: "t1", running: true, line: { seq: 7, at: AT } }]);
  await act(async () => done());
  expect(button("Running")).not.toBeNull();
  w.now([{ id: "t1", running: false, line: { seq: 7, at: AT }, code: 0 }]);
  expect([button("Run in the terminal") === null, screen.queryByText("Finished") === null]).toEqual([false, false]);
});

test("several lines, another language, what doesn't show, a reply still being written or one with no terminal beside it: Copy alone", () => {
  for (const text of ["```sh\ncd a\nls\n```\n", "```ts\nlet a = 1\n```\n", "```\nls\n```\n", "```sh\nls\u200b\n```\n", "```sh\nls \u202e txt\n```\n"]) {
    show(text);
    expect([text, button("Copy code") !== null, button("Run in the terminal")]).toEqual([text, true, null]);
    cleanup();
  }
  show(INSTALL, { more: { streaming: true } });
  expect(button("Run in the terminal")).toBeNull();
  cleanup();
  render(<ConversationView bot={{ id: "a", name: "Alpha" }} session="s" items={[reply(INSTALL)]} now={T} />);
  expect([button("Copy code") !== null, button("Run in the terminal")]).toEqual([true, null]);
});

test("below the block stand the last lines its terminal says, in colour, with the way there; a program that waits is typed to in the terminal", async () => {
  const w = show(INSTALL, { ran: [{ id: "t1", running: true, line: { seq: 7, at: AT } }] });
  w.say(`$ bun install && bun dev\r\n${Array.from({ length: 12 }, (_, i) => `line ${i + 1}\r\n`).join("")}\u001b[32mready\u001b[0m\r\nGo on? `);
  const log = await waitFor(() => screen.getByRole("group", { name: "What it says" }));
  expect(log.textContent).toBe("line 7\nline 8\nline 9\nline 10\nline 11\nline 12\nready\nGo on?");
  expect(log.querySelector('[data-style="success"]')!.textContent).toBe("ready");
  fireEvent.click(button("Open the terminal")!);
  fireEvent.click(await screen.findByRole("button", { name: "Type in terminal" }, { timeout: 4_000 }));
  expect(w.opened.mock.calls).toEqual([["t1"], ["t1", true]]);
  // Answered, it goes on.
  w.say("$ bun install && bun dev\r\nGo on? y\r\nworking\r\n");
  await waitFor(() => expect(button("Type in terminal") === null).toBe(true));
});

test("ended, it says how; closed, the block is as before; a press that wasn't taken says why", async () => {
  const line = { seq: 7, at: AT };
  const w = show(INSTALL, { ran: [{ id: "t1", running: false, line, code: 3 }], run: async () => { throw new Error("No terminal can be opened for this session here."); } });
  expect(screen.queryByText("Failed with code 3")).not.toBeNull();
  w.now([{ id: "t1", running: false, line, code: null }]);
  expect(screen.queryByText("Stopped")).not.toBeNull();
  // Another block's, or another reply's, isn't this one's.
  w.now([{ id: "t2", running: true, line: { seq: 7, at: AT + 40 } }, { id: "t3", running: true, line: { seq: 6, at: AT } }]);
  expect([button("Open the terminal"), button("Run in the terminal") === null]).toEqual([null, false]);
  fireEvent.click(button("Run in the terminal")!);
  await screen.findByText("No terminal can be opened for this session here.");
  expect(button("Run in the terminal")).not.toBeNull();
});

test("its environment out of reach: what stood there stays, and says so; Run is there and brings the reason", async () => {
  const w = show(INSTALL, { ran: [{ id: "t1", running: true, line: { seq: 7, at: AT }, away: true }], run: async () => { throw new Error("Studio can't be reached now, and this session is there. Try again when it is back."); } });
  w.say("$ bun install && bun dev\r\nGo on? ");
  await waitFor(() => expect(screen.queryByText("Studio can't be reached now.") !== null).toBe(true));
  await new Promise((r) => setTimeout(r, 1_500));
  expect(button("Type in terminal") === null).toBe(true);
  fireEvent.click(button("Run in the terminal")!);
  await screen.findByText(/^Studio can't be reached now, and this session is there/);
  expect(button("Run in the terminal") === null).toBe(false);
});

test("a block for Windows' own shells has Run where the session's environment is a Windows one", () => {
  const text = "```powershell\nGet-ChildItem\n```\n";
  show(text);
  expect([button("Copy code") === null, button("Run in the terminal") === null]).toEqual([false, true]);
  cleanup();
  show(text, { windows: true });
  expect(button("Run in the terminal") === null).toBe(false);
});
