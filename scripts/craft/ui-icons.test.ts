import { expect, test } from "bun:test";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import mappings from "../../vendor/craft/icons.json" with { type: "json" };
import shared from "../../vendor/craft/common-icons.json" with { type: "json" };
import { commonControls, editorIcons, namedPainter } from "./ui-icons";
import { outline } from "../icon-contours";

test("the shared Craft control names select MOSS contours, including similar commands", () => {
  const entry = (name: string) => `[[icon]]\nname = "${name}"\n`;
  const commands = commonControls(Object.keys(shared).map(entry).join(""));
  expect(commands.size).toBe(383);
  for (const prefix of ["stroke_join_", "stroke_cap_", "stroke_align_", "crop_overlay_", "keyframe_"]) {
    const icons = [...commands].filter(([key]) => key.startsWith(prefix)).map(([, name]) => name);
    expect(icons.length).toBeGreaterThanOrEqual(3);
    expect(new Set(icons).size).toBe(icons.length);
  }
  const code = namedPainter(commands);
  expect(code).toContain("if mirrored");
  expect(code).toContain('"stroke_cap_round"');
  expect(() => commonControls(entry("new_command"))).toThrow("Unknown or duplicate editor control");
  expect(() => commonControls(entry("undo") + entry("undo"))).toThrow("Unknown or duplicate editor control");
});

test("the Craft adapters name every pinned icon and all the function book variants explicitly", () => {
  expect(Object.keys(mappings.figcraft)).toHaveLength(179);
  expect(Object.keys(mappings.gridcraft)).toHaveLength(138);
  expect(Object.keys(mappings.gridcraft.FnBook)).toEqual(["Star", "Coins", "Question", "Letter", "Clock", "Magnifier", "Theta", "Dots"]);
  for (const id of ["figcraft", "gridcraft"] as const) {
    const rust = editorIcons(id);
    expect(rust).toContain(`side / ${art.grid.toFixed(4)}`);
    expect(rust).toContain(`Stroke::new(${art.stroke.toFixed(4)} * k, ink)`);
    expect(rust).not.toContain("_ =>");
    for (const [command, drawing] of Object.entries(mappings[id])) {
      if (typeof drawing === "string") {
        expect(rust).toContain("Icon::" + command);
        expect(rust).toContain("// " + drawing + "\n");
      } else {
        for (const sub of Object.keys(drawing)) expect(rust).toContain(`Icon::${command}(super::FnGlyph::${sub})`);
      }
    }
  }
  expect(() => editorIcons("missing")).toThrow("Unknown editor");
});

test("curves, open ends and both directions of circular arcs survive the transfer to egui", () => {
  const [whole, line] = outline("M12 4 A8 8 0 1 1 12 20 A8 8 0 1 1 12 4 Z M7 12 H17");
  expect(whole!.closed).toBe(true);
  expect(whole!.points[0]).toEqual([12, 4]);
  expect(whole!.points[13]![0]).toBeCloseTo(20);
  expect(whole!.points[26]).toEqual([12, 20]);
  expect(line).toEqual({ closed: false, points: [[7, 12], [17, 12]] });
  const reverse = outline("M12 4 A8 8 0 1 0 12 20")[0]!;
  expect(reverse.points[13]![0]).toBeCloseTo(4);
  expect(outline("M3 9 Q7 1 11 9")[0]!.points[8]).toEqual([7, 5]);
  expect(outline("M4 4 C4 12 20 12 20 4")[0]!.points[8]).toEqual([12, 10]);
  expect(() => outline("M4 3 A3 5 0 0 1 8 7")).toThrow("circular");
  expect(() => outline("M4 3 L8")).toThrow("Missing icon coordinate");
});

test("every complete MOSS contour fits the editor square, with room for its stroke", () => {
  for (const [name, path] of Object.entries(art.paths)) {
    const points = outline(path).flatMap(c => c.points.flat());
    expect(Math.min(...points), name).toBeGreaterThanOrEqual(art.stroke / 2);
    expect(Math.max(...points), name).toBeLessThanOrEqual(art.grid - art.stroke / 2);
  }
});
