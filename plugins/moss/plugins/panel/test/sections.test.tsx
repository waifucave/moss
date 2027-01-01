// The overview's sections moved by the person: by their grip, by the keyboard, and what is kept of it.
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { SessionView as Session } from "@waifucave/moss-plugin-sdk";
import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { KEEP_AFTER, SessionColumn } from "../client/entry";
import { SECTIONS } from "../client/order";
import { SessionView } from "../client/SessionView";
import { SESSION } from "../gallery/fixtures";

afterEach(cleanup);

const ids = () => [...document.querySelectorAll("[data-section]")].map((e) => e.getAttribute("data-section"));
const grip = (title: string) => screen.getByRole("button", { name: `Move ${title}` });
const HEIGHT = 100;
/** Each section 100 high, where the document and its own shift put it. */
function lay(): void {
  const place = (el: Element, top: () => number, height: number) => { el.getBoundingClientRect = () => ({ x: 0, y: top(), left: 0, right: 300, width: 300, top: top(), bottom: top() + height, height, toJSON: () => ({}) }) as DOMRect; };
  const all = [...document.querySelectorAll("[data-section]")];
  place(document.querySelector(".cl-session")!, () => 0, all.length * HEIGHT);
  all.forEach((el) => place(el, () => [...document.querySelectorAll("[data-section]")].indexOf(el) * HEIGHT, HEIGHT));
}
function point(el: Element, type: "pointerDown" | "pointerMove" | "pointerUp", y: number): void {
  const e = createEvent[type](el, { button: 0, pointerId: 1, pointerType: "mouse" });
  Object.defineProperty(e, "clientY", { value: y });
  fireEvent(el, e);
}
const after = (ms: number) => act(async () => { await Bun.sleep(ms); });

function Kept({ start = SECTIONS, said }: { start?: readonly string[]; said?: (o: string[]) => void }) {
  const [order, setOrder] = useState<readonly string[]>(start);
  return <SessionView {...SESSION} order={order} onOrder={(o) => { said?.(o); setOrder(o); }} />;
}

describe("the overview's sections", () => {
  test("stand in the person's order, in the document as on the screen; without a place to keep one, none has a grip", () => {
    render(<SessionView {...SESSION} order={["tasks", "changes", "environment", "agents", "connectors", "outputs", "pins"]} />);
    expect(ids()).toEqual(["tasks", "changes", "environment", "connectors", "outputs"]);
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
  });

  test("one alone has nothing to move past: no grip", () => {
    render(<SessionView environment={SESSION.environment} order={SECTIONS} onOrder={() => undefined} />);
    expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
  });

  test("dragged by its grip it passes the next at its middle, the others make room, and the order is told once, at the end", async () => {
    const told: string[][] = [];
    render(<Kept said={(o) => told.push(o)} />);
    const before = ids();
    lay();
    const g = grip("Where it runs");
    point(g, "pointerDown", 10);
    point(g, "pointerMove", 12);
    expect(document.querySelector("[data-held]")).toBeNull();
    point(g, "pointerMove", 70);
    const at = (i: number) => (document.querySelector(`[data-section="${before[i]}"]`) as HTMLElement).style.transform;
    expect([at(0), at(1), at(2)]).toEqual(["translateY(60px)", "translateY(-100px)", ""]);
    expect([told.length, ids()]).toEqual([0, before]);
    point(g, "pointerUp", 70);
    await after(220);
    expect(told.length).toBe(1);
    expect(ids()).toEqual([before[1]!, before[0]!, ...before.slice(2)]);
    expect(document.querySelector("[data-held]")).toBeNull();
    expect(at(0)).toBe("");
  });

  test("with less motion asked for, a dropped one stands in its place at once", async () => {
    const was = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q.includes("reduce") })) as never;
    try {
      render(<Kept />);
      const before = ids();
      lay();
      const g = grip("Where it runs");
      point(g, "pointerDown", 10);
      point(g, "pointerMove", 70);
      point(g, "pointerUp", 70);
      // Well before the slide of 180 ms would be over.
      await after(20);
      expect(ids().slice(0, 2)).toEqual([before[1]!, before[0]!]);
      expect(document.querySelector("[data-held]")).toBeNull();
    } finally { window.matchMedia = was; }
  });

  test("Escape while it is held puts it back", async () => {
    const told: string[][] = [];
    render(<Kept said={(o) => told.push(o)} />);
    const before = ids();
    lay();
    const g = grip("Where it runs");
    point(g, "pointerDown", 10);
    point(g, "pointerMove", 170);
    fireEvent.keyDown(window, { key: "Escape" });
    point(g, "pointerUp", 170);
    await after(220);
    expect([told, ids()]).toEqual([[], before]);
  });

  test("the arrow keys on the grip move it, the focus goes along, and where it stands is said; at the end nothing happens", () => {
    render(<Kept />);
    const before = ids(), n = before.length;
    grip("Where it runs").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(ids()).toEqual(before);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(ids()).toEqual([before[1]!, before[0]!, ...before.slice(2)]);
    expect(document.activeElement).toBe(grip("Where it runs"));
    expect(screen.getByRole("status").textContent).toBe(`Where it runs is now 2 of ${n}`);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(ids().at(-1)).toBe("environment");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(ids()).toEqual(before);
  });

  test("Alt and an arrow on a title moves its section; an arrow alone does not, and a folded one stays folded", () => {
    render(<Kept />);
    const before = ids();
    fireEvent.click(screen.getByRole("button", { name: "Fold Where it runs" }));
    const title = screen.getByRole("button", { name: "Unfold Where it runs" });
    title.focus();
    fireEvent.keyDown(title, { key: "ArrowDown" });
    expect(ids()).toEqual(before);
    fireEvent.keyDown(title, { key: "ArrowDown", altKey: true });
    expect(ids()[1]).toBe("environment");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unfold Where it runs" }));
  });
});

describe("what is kept of it", () => {
  const session: Session = { id: "code-1", kind: "coding", computer: "Studio", status: "idle", startedAt: 0, updatedAt: 0, root: "home/Studio/moss" };
  function column(settings: Record<string, unknown>) {
    const api = Object.assign(fakeApi({ sessions: { get: async () => session, list: async () => [session], watch: () => () => undefined }, computers: { list: async () => [] } } as never), { settings });
    const core = fakeCore({ "session.outputs": () => ({ items: [{ id: "o1", name: "Plan", kind: "page" }], more: 0 }), "session.changes": () => ({ label: "main", added: 3, removed: 1, files: 1, prs: [] }), "session.connectors": () => ({ total: 0, needSignIn: 0 }), "session.tasks": () => ({ tasks: [], running: 0, finished: 0 }) });
    render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => core })}><SessionColumn props={{ session: "code-1", sessionKind: "coding" }} /></TestLayer>);
  }

  test("the order the engine refused says why", async () => {
    column({ get: async () => undefined, set: async () => { throw new Error("The engine is away."); }, watch: () => () => undefined });
    await act(() => settle());
    fireEvent.keyDown(grip("Outputs"), { key: "Home" });
    await after(KEEP_AFTER.ms + 30);
    expect(screen.getByText("The engine is away.")).toBeTruthy();
  });

  test("the plugin's own setting holds the order; a move writes it whole, and the order they came in clears it", async () => {
    let kept: unknown = "changes,environment,agents,connectors,outputs,pins,tasks";
    const wrote: unknown[] = [];
    column({ get: async () => kept, set: async (k: string, v: unknown) => { wrote.push([k, v]); kept = v ?? undefined; }, watch: () => () => undefined });
    await act(() => settle());
    expect(ids()).toEqual(["changes", "environment", "outputs"]);
    const written = async () => { await after(KEEP_AFTER.ms + 30); await act(() => settle()); };
    fireEvent.keyDown(grip("Outputs"), { key: "Home" });
    await written();
    // Several in a row are written once, with where they end.
    fireEvent.keyDown(grip("Changes"), { key: "End" });
    fireEvent.keyDown(grip("Outputs"), { key: "ArrowDown" });
    await written();
    expect(ids()).toEqual(["environment", "outputs", "changes"]);
    expect(wrote).toEqual([
      ["sections", "outputs,changes,environment,agents,connectors,pins,tasks"],
      ["sections", "environment,outputs,changes,agents,connectors,pins,tasks"],
    ]);
  });

  test("a move just before the overview closes is kept too", async () => {
    let kept: unknown = "agents,environment";
    const wrote: unknown[] = [];
    column({ get: async () => kept, set: async (_: string, v: unknown) => { wrote.push(v); kept = v ?? undefined; }, watch: () => () => undefined });
    await act(() => settle());
    fireEvent.keyDown(grip("Changes"), { key: "Home" });
    cleanup();
    await settle();
    expect(wrote).toEqual(["agents,connectors,changes,outputs,pins,tasks,environment"]);
  });

  test("a move on another environment is followed, and one the engine refused goes back", async () => {
    let kept: unknown, say = () => undefined as void;
    column({ get: async () => kept, set: async () => { throw new Error("refused"); }, watch: (_: string, fn: () => void) => { say = fn; return () => undefined; } });
    await act(() => settle());
    expect(ids()).toEqual(["environment", "outputs", "changes"]);
    kept = "changes,environment";
    await act(async () => { say(); await settle(); });
    expect(ids()).toEqual(["changes", "environment", "outputs"]);
    fireEvent.keyDown(grip("Changes"), { key: "End" });
    expect(ids()).toEqual(["environment", "outputs", "changes"]);
    await after(KEEP_AFTER.ms + 30);
    await act(() => settle());
    expect(ids()).toEqual(["changes", "environment", "outputs"]);
  });
});
