// The shell's own page that starts a session (client/NewSession.tsx), which stands in when the start page's part stops.
import { fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NewSession } from "../client/NewSession";

afterEach(cleanup);

test("a start that fails is said, and the folder is chosen again: the one that was picked has been used up", async () => {
  let picks = 0;
  const core = fakeCore({
    "agent.backends": () => ({ backends: [{ id: "codex", name: "Codex", computers: [{ computer: "Studio", installed: true }] }] }),
    "computer.list": () => ({ computers: [{ name: "Studio", link: "self" }] }),
    "ui.pick": () => ({ token: `pick-${++picks}`, name: "website" }),
    "agent.options": () => ({ known: false }),
    "agent.start": () => { throw new Error("Codex didn't start."); },
  });
  render(<TestLayer runtime={runtimeWith({ core: () => core })}><NewSession onStarted={() => undefined} /></TestLayer>);
  await act(() => settle());
  fireEvent.click(screen.getByRole("button", { name: "Choose a folder…" }));
  await act(() => settle());
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  await act(() => settle());
  expect(screen.getByRole("alert").textContent).toBe("Codex didn't start.");
  expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Choose a folder…" })).toBeTruthy();
});
