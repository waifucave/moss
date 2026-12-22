// Sheets' MOSS toolbar (client/toolbar.tsx): its pickers and menus run GridCraft's commands with their parameters, More
// lists what didn't fit, About and the rest of GridCraft's own command list, and what fits is decided by the width there is.
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { iconArt } from "@waifucave/moss-plugin-sdk/ui";
import { runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { fitting, moreMenu, runsBare, SheetsToolbar, sizeText, toolbarIds, type EditorCommand } from "../client/toolbar";
import type { CellFormat } from "../client/editor";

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

function bar(o: { picks?: (string | null)[]; list?: EditorCommand[]; about?: () => void; format?: CellFormat } = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const shown: { items: unknown[] }[] = [];
  const picks = [...(o.picks ?? [])];
  const editor = { call: async (method: string, args: unknown[]) => { calls.push({ method, args }); return method === "commands" ? (o.list ?? LIST) : { ok: true }; } };
  const menu = async (items: readonly unknown[]) => { shown.push({ items: [...items] }); return picks.shift() ?? null; };
  render(
    <TestLayer runtime={runtimeWith({})} pluginId="office">
      <SheetsToolbar editor={editor as never} name={<span>Budget.xlsx</span>} menu={menu as never} {...(o.format !== undefined ? { format: o.format } : {})} {...(o.about !== undefined ? { about: o.about } : {})} />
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

  test("the font and size pickers show the active cell's own font and size, never a placeholder such as Aa or pt", () => {
    bar({ format: { font: "Calibri", size: 11 } });
    const font = screen.getByRole("button", { name: "Font" });
    const size = screen.getByRole("button", { name: "Font size" });
    expect(font.textContent).toBe("Calibri");
    expect(size.textContent).toBe("11");
    expect(font.className).toContain("office__tool--value");
    cleanup();
    bar({ format: { font: "Times New Roman Condensed Extra", size: 10.5 } });
    expect(screen.getByRole("button", { name: "Font" }).textContent).toBe("Times New Roman Condensed Extra");
    expect(screen.getByRole("button", { name: "Font size" }).textContent).toBe("10.5");
    cleanup();
    // Before the editor has said the cell's format, the pickers say what they are.
    bar();
    expect(screen.getByRole("button", { name: "Font" }).textContent).toBe("Font");
    expect(screen.getByRole("button", { name: "Font size" }).textContent).toBe("Size");
    for (const b of screen.getAllByRole("button")) expect(["Aa", "pt"]).not.toContain(b.textContent);
    expect(sizeText(0)).toBeUndefined();
    expect(sizeText(11.04)).toBe("11");
  });

  test("More has three solid dots, each two pens across", () => {
    bar();
    const path = screen.getByRole("button", { name: "More" }).querySelector('svg[data-moss-icon="more"] path')!;
    const ink = iconArt("more");
    expect(path.getAttribute("d")).toBe(ink.path);
    expect(path.getAttribute("stroke")).toBe("currentColor");
    const half = Number(path.getAttribute("stroke-width")) / 2;
    const dots = ink.path.split("M").filter(Boolean);
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      const radii = [...dot.matchAll(/A([\d.]+) ([\d.]+)/g)].map(m => Number(m[1]));
      expect(radii).toHaveLength(2);
      for (const r of radii) {
        expect(r).toBeLessThanOrEqual(half); // the stroke reaches the centre
        expect(r + half).toBeGreaterThanOrEqual(2 * half); // two pens across, the widest a solid dot can be
      }
    }
  });

  test("what fits is decided by the width there is: the controls that fit stay, in order; the rest go into More", () => {
    expect(fitting([30, 30, 30], 100)).toBe(3);
    expect(fitting([30, 30, 30], 65)).toBe(2);
    expect(fitting([30, 30, 30], 10)).toBe(0);
  });
});
