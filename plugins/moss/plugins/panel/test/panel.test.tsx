import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SessionView } from "../client/SessionView";
import { BOT_COLUMN, SESSION } from "../gallery/fixtures";

afterEach(cleanup);

describe("the session column", () => {
  test("shows where the session runs: the environment, the folders, the branch and each repository; its level stands under the box, not here; no phone switch", () => {
    render(<SessionView {...SESSION} />);
    const rows = [...document.querySelectorAll(".cl-session__section:first-child .cl-session__row")].map((e) => e.textContent);
    expect(rows).toEqual(["This environment", "moss · ~/projects", "garden-planner", "lane/f-m1", "acme/moss", "acme/site", "Instructions", "Memory", "Keep awake"]);
    expect(screen.queryByText(/^Level/)).toBeNull();
    // Every device already sees every bot (spec §6.4): nothing here switches one on.
    expect(screen.getAllByRole("switch").map((x) => x.getAttribute("aria-label")).filter((l) => !l!.endsWith(" in this session"))).toEqual(["Keep awake"]);
  });

  test("Instructions and Memory open their places, and are there only where there are any", () => {
    const onInstructions = mock(() => undefined), onMemory = mock(() => undefined);
    const { rerender } = render(<SessionView {...SESSION} environment={{ ...SESSION.environment!, onInstructions, onMemory }} />);
    fireEvent.click(screen.getByRole("button", { name: "Instructions" }));
    fireEvent.click(screen.getByRole("button", { name: "Memory" }));
    expect([onInstructions.mock.calls.length, onMemory.mock.calls.length]).toEqual([1, 1]);
    rerender(<SessionView {...SESSION} environment={{ computer: "Studio", here: true, folders: [] }} />);
    expect([screen.queryByText("Instructions"), screen.queryByText("Memory")]).toEqual([null, null]);
  });

  test("a pull request's three dots: open it, copy its link; the row itself opens it", () => {
    const onOpenPr = mock((_id: string) => undefined), onCopyPr = mock((_id: string) => undefined);
    render(<SessionView {...SESSION} changes={{ ...SESSION.changes!, onOpenPr, onCopyPr }} />);
    const dots = () => screen.getByRole("button", { name: "What to do with C0: rename to MOSS" });
    fireEvent.click(dots());
    expect(screen.getAllByRole("menuitem").map((e) => e.textContent)).toEqual(["Open pull request", "Copy its link"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy its link" }));
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(dots());
    fireEvent.click(screen.getByRole("menuitem", { name: "Open pull request" }));
    fireEvent.click(screen.getByRole("button", { name: /^C0: rename to MOSS/ }));
    expect([onCopyPr.mock.calls, onOpenPr.mock.calls]).toEqual([[["pr152"]], [["pr152"], ["pr152"]]]);
  });

  test("a pull request that isn't from the session's own branch says who linked it, and comes off the list; after four, the rest are asked for", () => {
    const onUnlinkPr = mock((_id: string) => undefined);
    render(<SessionView {...SESSION} changes={{ ...SESSION.changes!, onUnlinkPr }} />);
    const chips = () => screen.getAllByRole("button", { name: /^Linked by MOSS: / }).map((e) => e.getAttribute("aria-label"));
    expect(chips()).toEqual(["Linked by MOSS: A name with a space opens"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Show more" }).at(-1)!);
    expect(chips()).toEqual(["Linked by MOSS: A name with a space opens", "Linked by MOSS: The guide says how to pair a phone"]);
    fireEvent.click(screen.getByRole("button", { name: "Linked by MOSS: The guide says how to pair a phone" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Take off this list" }));
    expect([onUnlinkPr.mock.calls, screen.queryByRole("menu")]).toEqual([[["pr7"]], null]);
  });

  test("outputs are named in MOSS's own kinds", () => {
    render(<SessionView {...SESSION} />);
    expect(screen.getAllByText("Page").length).toBe(2);
    expect(screen.queryByText("Artifact")).toBeNull();
  });

  test("connectors say how many need signing in again; how full its context is stands under the box, not here", () => {
    render(<SessionView {...SESSION} connectors={{ total: 7, needSignIn: 2 }} />);
    expect(screen.getByRole("button", { name: "2 to sign in again" })).toBeTruthy();
    expect([screen.queryByRole("meter"), screen.queryByText("Context")]).toEqual([null, null]);
  });

  test("outputs open; changes show their stat, create a PR, and list the PRs", () => {
    const onOpen = mock((_id: string) => undefined);
    const onCreatePr = mock(() => undefined);
    render(<SessionView {...SESSION} outputs={{ ...SESSION.outputs!, onOpen }} changes={{ ...SESSION.changes!, onCreatePr }} />);
    fireEvent.click(screen.getByRole("button", { name: /Panel layout review/ }));
    expect(onOpen).toHaveBeenCalledWith("o1");
    expect(screen.getByRole("button", { name: "lane/f-m1: 41 files, 2844 added, 365 removed" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create PR" }));
    expect(onCreatePr).toHaveBeenCalledTimes(1);
    const prs = screen.getByText("F-M1: the conversation parts").closest("ul") as HTMLElement;
    expect(within(prs).getByText("moss #155")).toBeTruthy();
    expect(within(prs).getByText("moss #152")).toBeTruthy();
  });

  test("there is no Save: a session's setup isn't kept from here", () => {
    render(<SessionView {...SESSION} />);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("a bot's slim column shows its agents and outputs, and nothing about a folder", () => {
    const onOpenAgent = mock((_id: string) => undefined);
    // Even if the host passes a code session's parts, a bot's column leaves them out.
    render(<SessionView {...SESSION} {...BOT_COLUMN} onOpenAgent={onOpenAgent} openAgent="agent-export" />);
    for (const title of ["Agents and tasks", "Outputs"]) expect(screen.getByText(title)).toBeTruthy();
    for (const title of ["Where it runs", "Connectors", "Changes"]) expect(screen.queryByText(title)).toBeNull();
    expect(screen.queryByRole("button", { name: "Create PR" })).toBeNull();
    const agent = screen.getByRole("button", { name: /Fix the CSV export's dates/ });
    expect(agent.getAttribute("aria-current")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Weekly notes digest/ }));
    expect(onOpenAgent).toHaveBeenCalledWith("task-digest");
  });

  test("a section folds", () => {
    render(<SessionView {...SESSION} />);
    fireEvent.click(screen.getByRole("button", { name: "Fold Outputs" }));
    expect(screen.queryByText("Panel layout review")).toBeNull();
  });
});
