// Sheets' MOSS toolbar (client/toolbar.tsx): its pickers and menus run GridCraft's commands with their parameters, More
// lists what didn't fit, About and the rest of GridCraft's own command list, and what fits is decided by the width there is.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { fitting, moreMenu, runsBare, SheetsToolbar, toolbarIds, type EditorCommand } from "../client/toolbar";

afterEach(() => cleanup());

const LIST: EditorCommand[] = [
  { id: "home.bold", label: "Bold", menu: ["Home", "Font"], params: "{range?, on?}" },
  { id: "home.strikethrough", label: "Strikethrough", menu: ["Home", "Font"], params: "{range?, on?}" },
  { id: "home.fontName", label: "Font", menu: ["Home", "Font"], params: '{range?, name: "Calibri"}' },
  { id: "data.sortAscending", label: "Sort A to Z", menu: ["Data", "Sort & Filter"], params: "{range?}" },
  { id: "review.protectSheet", label: "Protect Sheet", menu: ["Review", "Protect"], params: "{}", enabled: false },
  { id: "file.save", label: "Save", menu: ["File"], params: "{}" },
  { id: "internal.thing", label: "Not on a ribbon", menu: [], params: "{}" },
];

function bar(o: { picks?: (string | null)[]; list?: EditorCommand[]; about?: () => void } = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const shown: { items: unknown[] }[] = [];
  const picks = [...(o.picks ?? [])];
  const editor = { call: async (method: string, args: unknown[]) => { calls.push({ method, args }); return method === "commands" ? (o.list ?? LIST) : { ok: true }; } };
  const menu = async (items: readonly unknown[]) => { shown.push({ items: [...items] }); return picks.shift() ?? null; };
  render(
    <TestLayer runtime={runtimeWith({})} pluginId="office">
      <SheetsToolbar editor={editor as never} name={<span>Budget.xlsx</span>} menu={menu as never} {...(o.about !== undefined ? { about: o.about } : {})} />
    </TestLayer>,
  );
  return { calls, shown };
}

describe("Sheets' MOSS toolbar", () => {
  test("a picker runs its command with the choice's parameters: font, size, colours, borders, merge", async () => {
    const b = bar({ picks: ["1", "3", "2", "4", "4", "2"] });
    for (const label of ["Font", "Font size", "Text colour", "Fill colour", "Borders", "Merge"]) {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: label })); await settle(); });
    }
    expect(b.calls.filter((c) => c.method === "execute").map((c) => c.args)).toEqual([
      ["home.fontName", { name: "Calibri" }],
      ["home.fontSize", { size: 11 }],
      ["home.fontColor", { color: "#FFFFFF" }],
      ["home.fillColor", { color: "#FF0000" }],
      ["home.borders", { preset: "all" }],
      ["home.mergeCells", {}],
    ]);
  });

  test("More lists About and GridCraft's other commands from its own list (its ribbon's names), and a pick runs it by id", async () => {
    let about = 0;
    const b = bar({ picks: ["data.sortAscending"], about: () => about++ });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "More" })); await settle(); });
    expect(b.calls[0]).toEqual({ method: "commands", args: [] });
    const items = JSON.stringify(b.shown[0]!.items);
    for (const want of ["About Sheets", "Strikethrough", "Sort A to Z", "Protect Sheet", "Data"]) expect(items).toContain(want);
    for (const gone of ['"Not on a ribbon"', '"id":"file.save"', '"id":"home.fontName"']) expect(items).not.toContain(gone);
    expect(b.calls.at(-1)).toEqual({ method: "execute", args: ["data.sortAscending", {}] });
    const c = bar({ picks: ["bar:about"], about: () => about++ });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "More" }).at(-1)!); await settle(); });
    expect(about).toBe(1);
    expect(c.calls.filter((x) => x.method === "execute")).toEqual([]);
  });

  test("More's GridCraft part: ribbon commands that run with no parameters, under tab and group, less the toolbar's own", () => {
    const m = moreMenu(LIST, toolbarIds());
    expect(m.map((x) => x.label)).toEqual(["Home", "Data", "Review"]);
    expect(JSON.stringify(m)).not.toContain("home.bold");
    expect(runsBare("{range?, on?}")).toBe(true);
    expect(runsBare("{}")).toBe(true);
    expect(runsBare("")).toBe(true);
    expect(runsBare('{range?, name: "Calibri"}')).toBe(false);
    expect(runsBare("{range?, preset: bottom|top, style?: thin|medium, color?}")).toBe(false);
    expect(runsBare("{range?, color: \"#C00000\" | {theme: 4, tint: -0.25}}")).toBe(false);
  });

  test("what fits is decided by the width there is: the controls that fit stay, in order; the rest go into More", () => {
    expect(fitting([30, 30, 30], 100)).toBe(3);
    expect(fitting([30, 30, 30], 65)).toBe(2);
    expect(fitting([30, 30, 30], 10)).toBe(0);
  });
});
