// The Routines page and its dialog over a pretend door: what a row says, what its menu does, its runs, and what a routine is made and changed with.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { momentWords, scheduleWords, specOf, timeOf } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { RoutinesPage } from "../client/RoutinesPage";
import { routineSource } from "../client/routine-source";
import { startSource } from "../client/start";
import { SAMPLE_DOOR } from "../gallery/new-session";
import { ROUTINES_NOW, SAMPLE_ROUTINES } from "../gallery/routines";

afterEach(() => cleanup());

function show(answers: Record<string, (p: any) => unknown> = {}, routines = SAMPLE_ROUTINES) {
  const calls: { method: string; params: any }[] = [], opened: string[] = [];
  const get = (p: { id: string }) => ({ routine: SAMPLE_ROUTINES.find((r) => r.id === p.id), instructions: "Update the packages.", runs: [SAMPLE_ROUTINES.find((r) => r.id === p.id)!.last!] });
  const call = async (method: string, params: unknown) => { calls.push({ method, params }); return answers[method]?.(params) ?? (method === "coderoutines.get" ? get(params as never) : method.startsWith("coderoutines.") ? {} : SAMPLE_DOOR(method, params)); };
  function Page() {
    const [source] = useState(() => startSource(call));
    const [mine] = useState(() => routineSource(call));
    return <RoutinesPage routines={routines} source={source} calls={mine} now={ROUTINES_NOW} here="Studio" onOpen={(s) => opened.push(s)} />;
  }
  render(<Page />);
  return { opened, of: (m: string) => calls.filter((c) => c.method === `coderoutines.${m}`).map((c) => c.params) };
}
const row = (name: string) => screen.getByRole("button", { name: `Runs of ${name}` }).closest("li")!;
const menu = (name: string, item: string) => { fireEvent.click(screen.getByRole("button", { name: `More for ${name}` })); fireEvent.click(screen.getByRole("menuitem", { name: item })); };
const at = { computer: "Studio", id: "r_flaky0001" };

test("each routine says when it runs, where, what comes next and how its last run went; one that waits is first and leads to its session", async () => {
  const h = show();
  expect([...document.querySelectorAll(".cv-projects__name")].map((e) => e.firstChild!.textContent)).toEqual(["Keep the packages fresh", "Find flaky tests", "Check the links in the docs", "Write the week's release notes", "Copy the photo index"]);
  expect(row("Keep the packages fresh").textContent).toContain("Needs you since 9:12 AM");
  expect(row("Find flaky tests").textContent).toContain("Every hour · api-server · Made by the agent of Mend the testsNext run: today at 4:00 PMLast run: failed 48m ago");
  expect(row("Keep the packages fresh").textContent).not.toContain("Made by");
  expect(row("Check the links in the docs").textContent).toContain("Mondays at 8:00 AM · docs-site · Laptop");
  expect(row("Write the week's release notes").textContent).toContain("Paused");
  expect(row("Copy the photo index").textContent).toContain("Workshop PC is off");
  expect(within(row("Copy the photo index")).queryByRole("button", { name: /^More/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await waitFor(() => expect(h.opened).toEqual(["agent_now"]));
});

test("its runs unfold and each opens its session, one of another environment brought here first", async () => {
  const h = show();
  fireEvent.click(screen.getByRole("button", { name: "Runs of Check the links in the docs" }));
  fireEvent.click(await within(row("Check the links in the docs")).findByRole("button", { name: /Every link works/ }));
  await waitFor(() => expect(h.opened).toEqual(["agent_r_links0001_21"]));
  expect(h.of("openRun")).toEqual([{ computer: "Laptop", session: "agent_r_links0001_21" }]);
});

test("run now, pause and resume, and delete, which asks first", async () => {
  const h = show();
  menu("Find flaky tests", "Run now");
  menu("Find flaky tests", "Pause");
  menu("Write the week's release notes", "Resume");
  expect(h.of("runNow")).toEqual([at]);
  expect(h.of("edit")).toEqual([{ ...at, patch: { paused: true } }, { computer: "Studio", id: "r_notes0001", patch: { paused: false } }]);
  menu("Find flaky tests", "Delete");
  expect(h.of("delete")).toEqual([]);
  fireEvent.click(within(screen.getByRole("group", { name: /Delete this routine/ })).getByRole("button", { name: "Delete" }));
  expect(h.of("delete")).toEqual([at]);
});

test("a run that is going on is stopped from its menu, and the times it let pass are said on it", async () => {
  const waiting = { computer: "Studio", id: "r_packages1" };
  const h = show({ "coderoutines.get": () => ({ routine: SAMPLE_ROUTINES[0], instructions: "", runs: [{ routine: waiting.id, session: "agent_now", startedAt: ROUTINES_NOW, outcome: "running", passedOver: 2 }] }) });
  menu("Keep the packages fresh", "Stop this run");
  expect(h.of("stop")).toEqual([waiting]);
  fireEvent.click(screen.getByRole("button", { name: "Runs of Keep the packages fresh" }));
  expect((await within(row("Keep the packages fresh")).findByRole("button", { name: /Needs you/ })).textContent).toContain("2 runs skipped");
  fireEvent.click(within(row("Find flaky tests")).getByRole("button", { name: /^More/ }));
  expect(screen.queryByRole("menuitem", { name: "Stop this run" })).toBeNull();
});

test("a refusal is said on its row", async () => {
  show({ "coderoutines.runNow": () => ({ refused: { about: "environment", why: "Its last run is still going." } }) });
  menu("Find flaky tests", "Run now");
  expect((await within(row("Find flaky tests")).findByRole("alert")).textContent).toBe("Its last run is still going.");
});

test("a new routine is made from its words, its time, its folder and the agent", async () => {
  const h = show({}, []);
  fireEvent.click(screen.getByRole("button", { name: "New routine" }));
  const dialog = screen.getByRole("dialog", { name: "New routine" }), create = within(dialog).getByRole("button", { name: "Create routine" }) as HTMLButtonElement;
  await within(dialog).findByRole("button", { name: /^Model/ });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), { target: { value: " Links " } });
  expect(create.disabled).toBe(true);
  fireEvent.change(within(dialog).getByRole("textbox", { name: /^What it should do/ }), { target: { value: "Check every link." } });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "How often" }), { target: { value: "week" } });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "Day" }), { target: { value: "5" } });
  fireEvent.change(within(dialog).getByLabelText("Time"), { target: { value: "16:30" } });
  fireEvent.click(create);
  await waitFor(() => expect(screen.queryAllByRole("dialog").length).toBe(0));
  const { root, model, effort, ...said } = h.of("create")[0];
  expect(said).toEqual({ computer: "Studio", name: "Links", schedule: "30 16 * * 5", instructions: "Check every link.", backend: "moss-code" });
  expect([typeof root, typeof model, typeof effort]).toEqual(["string", "string", "string"]);
});

test("what was typed for a routine stays through Escape and a press beside it; Cancel closes it", async () => {
  show({}, []);
  fireEvent.click(screen.getByRole("button", { name: "New routine" }));
  const dialog = screen.getByRole("dialog", { name: "New routine" });
  const told = within(dialog).getByRole("textbox", { name: /^What it should do/ }) as HTMLTextAreaElement;
  told.focus();
  fireEvent.change(told, { target: { value: "Check every link, every week, and write down the ones that are broken." } });
  fireEvent.keyDown(told, { key: "Escape" });
  fireEvent.mouseDown(document.querySelector(".cl-over-ground")!);
  expect([screen.queryByRole("dialog") !== null, told.value.startsWith("Check every link"), document.activeElement === told]).toEqual([true, true, true]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a change sends only what changed", async () => {
  const h = show();
  menu("Find flaky tests", "Edit");
  const dialog = await screen.findByRole("dialog", { name: "Edit routine" });
  fireEvent.change(within(dialog).getByRole("combobox", { name: "How often" }), { target: { value: "own" } });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Your own schedule" }), { target: { value: "every 2h" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(h.of("edit")).toEqual([{ ...at, patch: { schedule: "every 2h" } }]));
});

test("with no routine the page says what one is", () => {
  show({}, []);
  expect(screen.getByRole("heading", { name: "Coding work that comes back" })).toBeTruthy();
});

test("a schedule and the choices that make it, there and back, and its words", () => {
  for (const [spec, words] of [["0 * * * *", "Every hour"], ["30 9 * * *", "Every day at 9:30 AM"], ["0 9 * * 1-5", "Weekdays at 9:00 AM"], ["5 18 * * 0", "Sundays at 6:05 PM"], ["every 2h", "Every 2 hours"], ["0 0 1 * *", "0 0 1 * *"]] as const) {
    expect([specOf(timeOf(spec)), scheduleWords(spec)]).toEqual([spec, words]);
  }
  const now = new Date(2026, 11, 23, 15).getTime(), day = 86_400_000;
  expect([now, now + day, now - day, now + 3 * day, now + 20 * day].map((t) => momentWords(t, now))).toEqual(["today at 3:00 PM", "tomorrow at 3:00 PM", "yesterday at 3:00 PM", "Sat at 3:00 PM", "Jan 12 at 3:00 PM"]);
});
