// A project's two panels: its sessions with search and filter, live and with its environment off, and what the person said about it.
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { SessionView } from "@waifucave/moss-plugin-sdk";
import { fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { memberWord, ProjectContext, ProjectSessions, type ProjectPanelProps } from "../client/ProjectPanels";

afterEach(() => cleanup());
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const s = (id: string, title: string, more: Partial<SessionView> = {}): SessionView => ({ id, kind: "coding", computer: "Studio", title, status: "idle", startedAt: 1, updatedAt: 1, project: { id: "store", name: "Store" }, ...more }) as SessionView;
const SESSIONS = [s("a", "Checkout", { status: "prompting" }), s("b", "Inventory", { needsYou: { cards: 1, questions: 0 } }), s("c", "Photos", { computer: "Laptop" }), s("d", "Old", { archived: true })];
const PROJECT = { id: "store", name: "Store", computer: "Studio", root: "home/Studio/code/store", folders: ["home/Laptop/code/photos"], goal: "Sell chairs", instructions: "Small steps.", backend: "moss-code", createdAt: 1, updatedAt: 1, here: true };

async function mount(Panel: typeof ProjectSessions | typeof ProjectContext, o: { sessions?: SessionView[]; project?: object; props?: ProjectPanelProps } = {}) {
  const core = fakeCore({ "projects.get": () => ({ project: { ...PROJECT, ...o.project }, sessions: o.sessions ?? SESSIONS, suggestions: [] }) });
  render(<TestLayer runtime={runtimeWith({ core: () => core })}><Panel props={{ project: "store", session: "a", ...o.props }} /></TestLayer>);
  await settle();
  return core;
}
const rows = () => [...document.querySelectorAll(".cl-members__title")].map((e) => e.textContent);

test("a project's sessions with how each stands; an archived one is left out, and another environment is named", async () => {
  await mount(ProjectSessions);
  expect([...document.querySelectorAll(".cl-members__row")].map((e) => [...e.children].slice(1).map((c) => c.textContent).join(""))).toEqual(["CheckoutWorking", "InventoryApproval needed", "PhotosDoneLaptop"]);
  expect(document.querySelector('[aria-current="page"]')?.textContent).toContain("Checkout");
  fireEvent.change(screen.getByRole("textbox", { name: "Search sessions" }), { target: { value: "inv" } });
  expect(rows()).toEqual(["Inventory"]);
  fireEvent.change(screen.getByRole("textbox", { name: "Search sessions" }), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Show" }));
  expect(screen.getAllByRole("menuitemradio").map((e) => e.textContent)).toEqual(["All3", "Need you1", "Working1", "Done1", "Laptop1", "Studio2"]);
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Laptop/ }));
  expect(rows()).toEqual(["Photos"]);
});

test("a press opens a session, and one that can't be opened says why on its row", async () => {
  const opened: string[] = [];
  await mount(ProjectSessions, { props: { onOpenSession: async (id) => { if (id === "c") throw new Error("Studio can't be reached now."); opened.push(id); } } });
  fireEvent.click(screen.getByRole("button", { name: /Inventory/ }));
  fireEvent.click(screen.getByRole("button", { name: /Photos/ }));
  expect((await screen.findByRole("alert")).textContent).toBe("Studio can't be reached now.");
  expect(opened).toEqual(["b"]);
});

test("with its environment off the panel says whose sessions these are; with none yet it says what will come", async () => {
  await mount(ProjectSessions, { project: { offline: true } });
  expect(screen.getByRole("status").textContent).toBe("Studio is off. These are the sessions kept here.");
  cleanup();
  await mount(ProjectSessions, { sessions: [] });
  expect(document.querySelector(".cl-members__none")?.textContent).toBe("No sessions yet. Ask for some work and it shows here.");
  expect(document.querySelectorAll(".cl-members__tile")).toHaveLength(3);
});

test("the context: the goal, the folders with their environments, the instructions, and a way to change them", async () => {
  let edits = 0;
  await mount(ProjectContext, { props: { onEditProject: () => { edits++; } } });
  expect(document.querySelector(".cl-members--about")?.textContent).toBe("GoalSell chairsFoldersstoreMain · StudiophotosLaptopInstructionsSmall steps.Edit");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(edits).toBe(1));
});

test("the one word for a session", () => {
  expect([s("x", "", { needsYou: { cards: 0, questions: 1 } }), s("x", "", { failure: "crashed" }), s("x", "", { status: "stopped" }), s("x", "", { waiting: { tasks: 1, children: 0 } })].map(memberWord)).toEqual(["Waiting for you", "Crashed", "Stopped", "Waiting"]);
});
