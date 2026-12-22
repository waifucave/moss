import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { withCode, withoutTicks } from "../client/inline-code";

afterEach(cleanup);

describe("a description's `code` spans", () => {
  test("are drawn as inline code and nothing else is read as Markdown", () => {
    const { container } = render(<p>{withCode("Shows usage from `agy -p /usage` and **keeps** `claude` signed in.")}</p>);
    expect([...container.querySelectorAll("code")].map((c) => c.textContent)).toEqual(["agy -p /usage", "claude"]);
    expect(container.textContent).toBe("Shows usage from agy -p /usage and **keeps** claude signed in.");
  });

  test("a lone backtick stays as typed, and a tooltip has none", () => {
    const { container } = render(<p>{withCode("It's a ` alone")}</p>);
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).toBe("It's a ` alone");
    expect(withoutTicks("Runs `claude` now")).toBe("Runs claude now");
  });
});
