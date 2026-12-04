// WinFsp's credit in MOSS Code's Settings (client/OpenSource.tsx): on Windows its notice and its repository's address; elsewhere nothing.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { OpenSourceRow, WINFSP_CREDIT, WINFSP_REPOSITORY } from "../client/OpenSource";
import * as pin from "../../../../../packages/core/src/mount/winfsp-pin";

afterEach(cleanup);

describe("the open-source software row", () => {
  test("on Windows: WinFsp's notice and its repository's address", () => {
    const { container } = render(<OpenSourceRow windows />);
    expect(container.textContent).toContain(WINFSP_CREDIT);
    expect(container.querySelector("[data-winfsp-link]")?.textContent).toBe(WINFSP_REPOSITORY);
  });

  test("its address is a link that opens in the person's browser", () => {
    const opened: string[] = [];
    const { container } = render(<OpenSourceRow windows onOpenLink={(u) => opened.push(u)} />);
    const link = container.querySelector("a[data-winfsp-link]")!;
    expect(link.getAttribute("href")).toBe(WINFSP_REPOSITORY);
    fireEvent.click(link);
    expect(opened).toEqual([WINFSP_REPOSITORY]);
  });

  test("in the pinned words (the core's one pin)", () => {
    expect(WINFSP_CREDIT).toBe(pin.WINFSP_CREDIT);
    expect(WINFSP_REPOSITORY).toBe(pin.WINFSP_REPOSITORY);
  });

  test("elsewhere: nothing", () => {
    expect(render(<OpenSourceRow windows={false} />).container.textContent).toBe("");
  });
});
