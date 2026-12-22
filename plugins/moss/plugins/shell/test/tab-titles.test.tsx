// A panel's part names its tab (`useTabTitle`): the shell keeps that title per tab, as plain text, and gives the tab back its
// entry's title when the part says nothing or goes.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import { catalogSpot, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { Spot, useTabTitle } from "@waifucave/moss-plugin-sdk/ui";
import { cleanTabTitle, TAB_TITLE_MAX, useTabTitles, type TabTitles } from "../client/tab-titles";

afterEach(cleanup);

describe("a tab's title as the shell keeps it", () => {
  test("plain text: controls and line breaks fold to one space, the ends are trimmed", () => {
    expect(cleanTabTitle("  Budget\n2026.xlsx\t ")).toBe("Budget 2026.xlsx");
    expect(cleanTabTitle("a\u202eb\u0007c")).toBe("a b c");
  });

  test("a title with markup in it stays its text", () => {
    expect(cleanTabTitle("<b>Report</b>.pdf")).toBe("<b>Report</b>.pdf");
  });

  test("anything but a non-blank string gives the entry's own title back", () => {
    for (const raw of [undefined, null, 3, {}, ["x"], "", "   \n"]) expect(cleanTabTitle(raw)).toBeUndefined();
  });

  test("a long title is cut to the most a tab keeps, never inside a surrogate pair", () => {
    expect(cleanTabTitle("x".repeat(1000))!.length).toBe(TAB_TITLE_MAX);
    const t = cleanTabTitle(`${"x".repeat(TAB_TITLE_MAX - 1)}😀tail`)!;
    expect(t).toBe("x".repeat(TAB_TITLE_MAX - 1));
  });
});

describe("a panel part names its own tab", () => {
  let seen: TabTitles | undefined;
  function Host({ show, file }: { show: boolean; file?: string }) {
    const titles = useTabTitles();
    seen = titles;
    return show ? <Spot name="panel" spotKey="sheets" props={{ app: "sheets", setTitle: titles.setterFor("p#sheets"), file }} /> : null;
  }
  function SheetsPanel({ props }: { props: { file?: string } }) {
    useTabTitle(props.file);
    return <p>{props.file ?? "Nothing open"}</p>;
  }
  const runtime = runtimeWith({
    spot: catalogSpot,
    entries: [{ pluginId: "p", id: "sheets", spot: "panel", key: "sheets", component: "SheetsPanel", fields: { title: "Sheets" } }],
    component: (_p, name) => (name === "SheetsPanel" ? (SheetsPanel as never) : undefined),
  });
  const mount = (show: boolean, file?: string) => (
    <TestLayer runtime={runtime} spot="app.root">
      <Host show={show} {...(file !== undefined ? { file } : {})} />
    </TestLayer>
  );

  test("the file's name, then a rename, then nothing open, then the part gone", async () => {
    const r = render(mount(true, "Budget.xlsx"));
    await act(() => settle());
    expect(seen!.titleOf("p#sheets")).toBe("Budget.xlsx");
    r.rerender(mount(true, "Budget 2027.xlsx"));
    await act(() => settle());
    expect(seen!.titleOf("p#sheets")).toBe("Budget 2027.xlsx");
    r.rerender(mount(true));
    await act(() => settle());
    expect(seen!.titleOf("p#sheets")).toBeUndefined();
    r.rerender(mount(true, "Payroll.xlsx"));
    await act(() => settle());
    expect(seen!.titleOf("p#sheets")).toBe("Payroll.xlsx");
    r.rerender(mount(false));
    await act(() => settle());
    expect(seen!.titleOf("p#sheets")).toBeUndefined();
  });

  test("the setter a view is handed stays the same function while it lives", () => {
    const got: ((t: unknown) => void)[] = [];
    function Twice() {
      const t = useTabTitles();
      const [, bump] = useState(0);
      got.push(t.setterFor("v"));
      useEffect(() => { if (got.length < 3) bump((n) => n + 1); });
      return null;
    }
    render(<Twice />);
    expect(got.length).toBeGreaterThan(1);
    expect(new Set(got).size).toBe(1);
  });

  test("outside a panel the hook does nothing", async () => {
    function Elsewhere() {
      useTabTitle("Anything");
      return <p>here</p>;
    }
    render(<TestLayer runtime={runtimeWith({})}><Elsewhere /></TestLayer>);
    await act(() => settle());
    expect(document.body.textContent).toContain("here");
  });
});
