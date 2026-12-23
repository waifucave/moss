import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Page, PageButton, PageIconButton, PageKinds, PageRow, PageSearch } from "@waifucave/moss-plugin-sdk/page";

afterEach(cleanup);

test("a page: its title, its search and its main button, its kinds under them", () => {
  const did: string[] = [];
  render(
    <Page title="Library" actions={<PageSearch label="Search" value="" keys={["⌘", "F"]} onChange={(v) => did.push(v)} onSubmit={() => did.push("asked")} />}>
      <PageRow start={<PageKinds label="Kinds" kinds={[{ id: "all", title: "All" }, { id: "sheets", title: "Sheets" }]} on="all" onPick={(k) => did.push(k)} />}>
        <PageIconButton label="Sort" icon={null} onClick={() => did.push("sort")} />
        <PageButton main menu onClick={() => did.push("new")}>New</PageButton>
      </PageRow>
    </Page>,
  );
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Library");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "beds" } });
  fireEvent.submit(screen.getByRole("search"));
  expect(screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true");
  for (const name of ["Sheets", "Sort", "New"]) fireEvent.click(screen.getByRole("button", { name }));
  expect(did).toEqual(["beds", "asked", "sheets", "sort", "new"]);
});
