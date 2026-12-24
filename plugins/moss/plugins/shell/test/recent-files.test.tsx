// The last files under the box that starts a chat (client/RecentFiles.tsx).
import { settle } from "@waifucave/moss-plugin-sdk/ui/testing";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { AGAIN, RecentFiles } from "../client/RecentFiles";

afterEach(cleanup);
const file = (n: number) => ({ id: `f${n}`, name: `Plan ${n}.docx`, kind: "document", at: Date.now() - n * 300_000, computer: "Studio" });

test("the last three files of the sessions, each with its small picture; a press opens it, and Show all the library", async () => {
  AGAIN.ms = 1;
  const asked: [string, unknown][] = [];
  const went: string[] = [];
  let answers = 0;
  render(<RecentFiles onFile={(id) => went.push(id)} onAll={() => went.push("all")} ask={async (method, params) => {
    asked.push([method, params]);
    if (method === "library.preview") return { text: "Doors at six" };
    // Another environment is asked still: its files come with a later answer.
    return answers++ === 0 ? { items: [file(1)], asking: true } : { items: [file(1), file(2), file(3)], asking: false };
  }} />);
  await act(() => settle(30));
  expect(asked[0]).toEqual(["library.list", { from: "sessions", limit: 3 }]);
  expect(asked.filter(([m]) => m === "library.list")).toHaveLength(2);
  const cards = [1, 2, 3].map((n) => screen.getByRole("button", { name: new RegExp(`^Plan ${n}`) }));
  expect(cards[1]!.querySelector(".cl-recent-files__when")?.textContent).toBe("10 min");
  expect(cards[0]!.querySelector(".cl-search__text")?.textContent).toBe("Doors at six");
  fireEvent.click(cards[1]!);
  fireEvent.click(screen.getByRole("button", { name: "Show all" }));
  expect(went).toEqual(["f2", "all"]);
});

test("with no file yet, or a library that doesn't answer, nothing stands there", async () => {
  const r = render(<RecentFiles onFile={() => {}} onAll={() => {}} ask={async () => ({ items: [], asking: false })} />);
  await act(() => settle(10));
  expect(r.container.innerHTML).toBe("");
  cleanup();
  const s = render(<RecentFiles onFile={() => {}} onAll={() => {}} ask={async () => { throw new Error("no"); }} />);
  await act(() => settle(10));
  expect(s.container.innerHTML).toBe("");
});
