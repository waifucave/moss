// The Projects page and its dialog over a pretend door: what is listed, what a press opens, what a project is made with, and what a change sends.
import { afterEach, expect, test } from "bun:test";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ProjectsPage } from "../client/ProjectsPage";
import { agoOf, projectFor, projectSource, projectsShown } from "../client/project-source";
import { startSource } from "../client/start";
import { NOW, SAMPLE_PROJECTS } from "../gallery/projects";
import { SAMPLE_DOOR } from "../gallery/new-session";

afterEach(() => cleanup());
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

function show(answers: Record<string, (p: any) => unknown> = {}, projects = SAMPLE_PROJECTS) {
  const calls: { method: string; params: any }[] = [], opened: string[] = [];
  const call = async (method: string, params: unknown) => { calls.push({ method, params }); return method.startsWith("projects.") ? answers[method]?.(params) ?? {} : (answers[method]?.(params) ?? SAMPLE_DOOR(method, params)); };
  function Page() {
    const [source] = useState(() => startSource(call));
    const [dialog, setDialog] = useState<{ edit?: string } | undefined>();
    return <ProjectsPage projects={projects} source={source} calls={projectSource(call)} now={NOW} here="Studio" dialog={dialog} onDialog={setDialog} onOpen={(id) => opened.push(id)} />;
  }
  const view = render(<Page />);
  const refresh = (next: typeof projects) => { projects = next; view.rerender(<Page />); };
  return { opened, refresh, of: (m: string) => calls.filter((c) => c.method === m).map((c) => c.params) };
}
const names = () => [...document.querySelectorAll(".cv-projects__name")].map((e) => e.textContent);
const card = (name: string) => screen.getByRole("button", { name: `Open ${name}` }).closest("li")!;

test("the pinned ones first, then what needs the person and the latest; each says how it stands and where it is", () => {
  show();
  expect(names()).toEqual(["Storefront", "Garden planner", "Photo sorter", "Meeting notes", "Radio archive"]);
  expect(card("Storefront").textContent).toContain("Needs you · 2 working");
  expect(card("Photo sorter").textContent).toContain("3 sessionsLaptop3h");
  expect(card("Meeting notes").textContent).toContain("No sessions yet");
  expect(card("Radio archive").textContent).toContain("Workshop PC is off");
  const finished = () => { fireEvent.click(screen.getByRole("button", { name: /^Order/ })); fireEvent.click(screen.getByRole("menuitemradio", { name: "Finished" })); };
  finished();
  expect(names()).toEqual(["Recipes"]);
  finished();
  fireEvent.click(screen.getByRole("button", { name: "Search projects" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search projects" }), { target: { value: "laptop" } });
  expect(names()).toEqual(["Photo sorter"]);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search projects" }), { target: { value: "zebra" } });
  expect(screen.getByRole("status").textContent).toBe("No project by that name");
});

test("a press opens it; one kept elsewhere is brought here first, and one whose environment is off says so and can be changed", async () => {
  const h = show({ "projects.openSession": ({ project }) => (project === "radio" ? { refused: { about: "environment", why: "Workshop PC can't be reached now." } } : { ok: true }), "projects.edit": () => ({ ok: true }) });
  fireEvent.click(screen.getByRole("button", { name: "Open Storefront" }));
  fireEvent.click(screen.getByRole("button", { name: "Open Photo sorter" }));
  await waitFor(() => expect(h.opened).toEqual(["store", "photos"]));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Open Radio archive" }));
  expect((await within(card("Radio archive")).findByRole("alert")).textContent).toBe("Workshop PC can't be reached now.");
  expect(h.opened).toEqual(["store", "photos"]);
  expect(h.of("projects.openSession")).toEqual([{ project: "photos", session: "photos" }, { project: "radio", session: "radio" }]);
  fireEvent.click(screen.getByRole("button", { name: "More for Radio archive" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  await waitFor(() => expect(h.of("projects.edit")).toEqual([{ id: "radio", patch: { pinned: true } }]));
});

test("a new project is made with its look, goal and folders, and opens", async () => {
  const h = show({ "projects.create": () => ({ project: "agent_new" }) }, []);
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  const dialog = screen.getByRole("dialog", { name: "New project" });
  const create = within(dialog).getByRole("button", { name: "Create project" }) as HTMLButtonElement;
  await within(dialog).findByRole("button", { name: /^Model/ });
  expect(create.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: " Shop " } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Icon and colour" }));
  fireEvent.click(within(dialog).getByRole("radio", { name: "Purple" }));
  fireEvent.click(within(dialog).getByRole("radio", { name: "leaf" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: /^What do you want/ }), { target: { value: "Sell chairs" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /^docs-site/ }));
  expect(create.disabled).toBe(false);
  fireEvent.click(create);
  await waitFor(() => expect(h.opened).toEqual(["agent_new"]));
  const { root, folders, model, effort, ...said } = h.of("projects.create")[0];
  expect(said).toEqual({ name: "Shop", icon: "leaf", colour: "purple", goal: "Sell chairs", backend: "moss-code", computer: "Studio" });
  expect([typeof root, folders.length, typeof model, typeof effort]).toEqual(["string", 1, "string", "string"]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a project made for a session takes it in; one that can't go in is said, and the project stays", async () => {
  const asked: [string, unknown][] = [], answers: object[] = [{ ok: true }, { refused: { about: "session", why: "It works on Laptop." } }];
  const calls = projectFor("alone", projectSource(async (method, params) => { asked.push([method, params]); return method === "projects.create" ? { project: "shop" } : answers.shift(); }));
  const request = { name: "Shop", agent: "moss-code", computer: "Studio", folder: { token: "f1", name: "shop" }, folders: [] } as never;
  expect(await calls.create(request)).toEqual({ project: "shop" });
  expect(asked[1]).toEqual(["projects.moveSession", { session: "alone", project: "shop" }]);
  expect(await calls.create(request)).toEqual({ project: "shop", note: "The project is there. The session couldn't go into it: It works on Laptop." });
});

test("a refusal is said in the dialog, and what was written stays", async () => {
  show({ "projects.create": () => ({ refused: { about: "environment", why: "Laptop can't be reached now." } }) }, []);
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  await screen.findByRole("button", { name: /^Model/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Shop" } });
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Laptop can't be reached now.");
  expect((screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement).value).toBe("Shop");
});

test("a project made where it can't be opened from yet: said in the dialog, with only Close left", async () => {
  const note = "“Shop” was started on Laptop, but can't be opened from here yet. It comes into your list by itself.";
  const h = show({ "projects.create": () => ({ project: "s_new", note }) }, []);
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  await screen.findByRole("button", { name: /^Model/ });
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Shop" } });
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  await screen.findByText(note);
  expect([screen.queryByRole("alert"), screen.queryByRole("button", { name: "Create project" }), h.opened]).toEqual([null, null, []]);
  expect(screen.getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
});

test("a change sends only what changed; an emptied field is taken out, and a folder can be left out", async () => {
  const h = show({ "projects.edit": () => ({ ok: true }) });
  fireEvent.click(screen.getByRole("button", { name: "More for Storefront" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  const dialog = screen.getByRole("dialog", { name: "Edit project" });
  expect(within(dialog).queryByRole("button", { name: /^(Model|Agent)/ })).toBeNull();
  expect((within(dialog).getByRole("textbox", { name: /^Instructions/ }) as HTMLTextAreaElement).value).toContain("Keep every change small");
  fireEvent.change(within(dialog).getByRole("textbox", { name: /^What do you want/ }), { target: { value: "" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Leave out photos" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(h.of("projects.edit")).toEqual([{ id: "store", patch: { goal: null, folders: [] } }]));
  await waitFor(() => expect(screen.queryAllByRole("dialog").length).toBe(0));
  expect(h.opened).toEqual([]);
});

test("saving a rename and a folder removal keeps edits that arrived from another window", async () => {
  const h = show();
  fireEvent.click(screen.getByRole("button", { name: "More for Storefront" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Shop" } });
  fireEvent.click(screen.getByRole("button", { name: "Leave out photos" }));
  const store = SAMPLE_PROJECTS[0]!;
  const added = "home/Studio/code/orders";
  h.refresh([{ ...store, goal: "Keep orders", instructions: "Check totals", icon: "leaf", colour: "purple", folders: [...store.folders!, added] }]);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await settle();
  expect(h.of("projects.edit")).toEqual([{ id: store.id, patch: { name: "Shop", folders: [added] } }]);
});

test("with no project the page says what one is, and Escape closes the dialog", async () => {
  show({}, []);
  expect(screen.getByRole("heading", { name: "A project is one conversation" })).toBeTruthy();
  expect(screen.getByRole("figure", { name: "An example" }).textContent).toContain("I started a session for that.");
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await settle();
});

test("Escape that only cancels a word's conversion leaves the New project window open", async () => {
  show({}, []);
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  const name = screen.getByRole("textbox", { name: "Name" });
  fireEvent.keyDown(name, { key: "Escape", isComposing: true });
  fireEvent.keyDown(name, { key: "Escape", keyCode: 229 });
  expect(screen.queryByRole("dialog")).not.toBeNull();
  await settle();
});

test("what was typed in the New project window stays through Escape and a press beside it; its cross closes it", async () => {
  show({}, []);
  fireEvent.click(screen.getByRole("button", { name: "New project" }));
  const name = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
  fireEvent.change(name, { target: { value: "お店" } });
  fireEvent.keyDown(name, { key: "Escape" });
  fireEvent.mouseDown(document.querySelector(".cl-over-ground")!);
  expect([screen.queryByRole("dialog") !== null, name.value, document.activeElement === name]).toEqual([true, "お店", true]);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await settle();
});

test("the dialog lies over the whole window, holds the Tab key, and gives the focus back", async () => {
  const { Over } = await import("../client/Over");
  function Whole() {
    const [open, setOpen] = useState(false);
    return <div className="cl-window"><aside>Sidebar</aside><main><button type="button" onClick={() => setOpen(true)}>Open it</button>{open && <Over onAside={() => setOpen(false)}><input aria-label="First" autoFocus /><button type="button">Last</button></Over>}</main></div>;
  }
  render(<Whole />);
  const opener = screen.getByRole("button", { name: "Open it" });
  opener.focus();
  fireEvent.click(opener);
  const ground = document.querySelector(".cl-over-ground")!;
  expect(ground.parentElement!.className).toBe("cl-window");
  expect(document.activeElement).toBe(screen.getByLabelText("First"));
  fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Last" }));
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(screen.getByLabelText("First"));
  fireEvent.mouseDown(ground);
  expect(document.querySelector(".cl-over-ground")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("the order by name, and how long ago in a few letters", () => {
  expect(projectsShown(SAMPLE_PROJECTS, { find: "", sort: "name", finished: false }).rest.map((p) => p.name)).toEqual(["Meeting notes", "Photo sorter", "Radio archive"]);
  expect([10_000, 5 * 60_000, 3 * 3_600_000, 2 * 86_400_000].map((ms) => agoOf(NOW - ms, NOW))).toEqual(["now", "5m", "3h", "2d"]);
});
