// The keys that open a panel, and how the options page writes them.
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { panelOfKey, setLayout, writtenKey } from "../client/panel-keys";
import { PanelOptions } from "../client/PanelOptions";

afterEach(cleanup);

const press = (key: string, o: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

test("a Mac's keys and the others' ask for the same panels; any other press asks for none", () => {
  expect([["D", true], ["b", true], ["F", true], ["j", false]].map(([key, shiftKey]) => panelOfKey(press(key as string, { metaKey: true, shiftKey: shiftKey as boolean }), false, true))).toEqual(["diff", "browser", "files", "terminal"]);
  expect(panelOfKey(press("D", { ctrlKey: true, shiftKey: true }), false, false)).toBe("diff");
  expect([press("d", { metaKey: true }), press("D", { shiftKey: true }), press("D", { metaKey: true, shiftKey: true, altKey: true }), press("D", { ctrlKey: true, shiftKey: true })].map((e) => panelOfKey(e, false, true))).toEqual([undefined, undefined, undefined, undefined]);
});

test("a terminal keeps its own Ctrl keys on Windows and Linux; a Mac's are the app's everywhere", () => {
  expect([panelOfKey(press("j", { ctrlKey: true }), true, false), panelOfKey(press("j", { metaKey: true }), true, true)]).toEqual([undefined, "terminal"]);
});

test("the options page writes a panel's keys and what it holds; the keys are no part of the button's name", () => {
  expect([writtenKey("diff", true), writtenKey("terminal", true), writtenKey("diff", false), writtenKey("tasks", true)]).toEqual(["\u21e7\u2318D", "\u2318J", "Ctrl+Shift+D", undefined]);
  render(<PanelOptions options={[{ id: "tasks", title: "Background tasks", icon: <i />, note: "3 running" }, { id: "diff", title: "Changes", icon: <i />, keys: writtenKey("diff", true)! }]} onOpen={() => undefined} />);
  expect([...document.querySelectorAll("[data-panel-option]")].map((e) => e.textContent)).toEqual(["Background tasks3 running", "Changes\u21e7\u2318D"]);
  expect(document.querySelector(".cl-panel-options__keys")!.getAttribute("aria-hidden")).toBe("true");
});

test("the side chat's key is where the sign is, or in its place on a keyboard that has it only with Shift; never over another letter's shortcut", () => {
  const on = (key: string, code: string) => panelOfKey({ ...press(key, { metaKey: true }), code }, false, true);
  expect([on(";", "Semicolon"), on(";", "Comma"), on("\u00e7", "Semicolon"), on("\u00f6", "Semicolon")]).toEqual(["side-chat", "side-chat", "side-chat", "side-chat"]);
  // A French keyboard's M and a Dvorak one's S stand there.
  expect([on("m", "Semicolon"), on("s", "Semicolon")]).toEqual([undefined, undefined]);
  const written = (keys: [string, string][] | undefined) => { setLayout(keys === undefined ? undefined : new Map(keys)); return writtenKey("side-chat", true); };
  expect([written(undefined), written([["Semicolon", ";"]]), written([["Semicolon", "\u00e7"]]), written([["Semicolon", "m"], ["Comma", ";"]]), written([["Semicolon", "m"]])]).toEqual(["\u2318;", "\u2318;", "\u2318\u00c7", "\u2318;", "\u2318;"]);
  setLayout(undefined);
});
