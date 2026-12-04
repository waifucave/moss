// WinFsp's credit in MOSS Code's Settings (client/OpenSource.tsx): on Windows its notice and its repository's address; elsewhere nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { OpenSourceRow, WINFSP_CREDIT, WINFSP_REPOSITORY } from "../client/OpenSource";

afterEach(cleanup);

describe("the open-source software row", () => {
  test("on Windows: WinFsp's notice and its repository's address", () => {
    const { container } = render(<OpenSourceRow windows />);
    expect(container.textContent).toContain(WINFSP_CREDIT);
    expect(container.querySelector("[data-winfsp-link]")?.textContent).toBe(WINFSP_REPOSITORY);
  });

  test("elsewhere: nothing", () => {
    expect(render(<OpenSourceRow windows={false} />).container.textContent).toBe("");
  });
});
