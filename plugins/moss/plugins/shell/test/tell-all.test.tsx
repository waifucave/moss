// "Tell every session" (client/TellAll.tsx): words written and not sent are not thrown away by a slip.
import { fakeCore, runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TellAll } from "../client/TellAll";

afterEach(cleanup);

test("what was written to every session stays through Escape and a press beside the window; Cancel closes it", () => {
  let closed = 0;
  const core = fakeCore({});
  render(<TestLayer runtime={runtimeWith({ core: () => core })}><TellAll project="store" name="Storefront" from={null} aside={false} onClose={() => { closed += 1; }} /></TestLayer>);
  const field = screen.getByRole("textbox", { name: "Message to every session of Storefront" }) as HTMLTextAreaElement;
  fireEvent.change(field, { target: { value: "メートルを使ってください。" } });
  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.mouseDown(document.querySelector(".cl-over-ground")!);
  expect([closed, field.value]).toEqual([0, "メートルを使ってください。"]);
  fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
  expect(closed).toBe(1);
});
