// The window over MOSS Code's window (ui/window-over): its name, its cross, Escape, and a form's Return.
import "./setup";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WindowOver } from "@waifucave/moss-plugin-sdk/window-over";

afterEach(cleanup);

test("it is named by its title; the cross and Escape close it, a key something in it took doesn't", () => {
  let closed = 0;
  render(<WindowOver title="Move this session" closeLabel="Close" onClose={() => closed++}><button type="button" onKeyDown={(e) => { if (e.key === "Escape") e.preventDefault(); }}>menu</button><input aria-label="Name" /></WindowOver>);
  screen.getByRole("dialog", { name: "Move this session" });
  fireEvent.keyDown(screen.getByText("menu"), { key: "Escape" });
  expect(closed).toBe(0);
  fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(closed).toBe(2);
});

test("as a form it is sent once, by its button or Return, and the cross sends nothing", () => {
  let sent = 0;
  render(<WindowOver title="New project" closeLabel="Close" onClose={() => undefined} onSubmit={() => sent++} foot={<button type="submit">Create</button>}><input aria-label="Name" /></WindowOver>);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(sent).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Create" }));
  fireEvent.submit(screen.getByLabelText("Name"));
  expect(sent).toBe(2);
});

test("its sheet is in the app's, and holds no colour of its own", () => {
  const sheet = readFileSync(join(import.meta.dir, "../../../../../packages/plugin-sdk/src/ui/window-over/window-over.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(sheet).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  expect(readFileSync(join(import.meta.dir, "../../../../../apps/desktop/scripts/build.ts"), "utf8")).toContain('"window-over", "window-over.css"');
});
