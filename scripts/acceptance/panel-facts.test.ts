import { expect, test } from "bun:test";
import { panelFacts } from "./example-steps";

// The same expression the runner sends to the shell document, with its three tab rows.
test("Files and two same-named Sheets tabs resolve to the selected editor row", () => {
  const tabs = ["files", "office#sheets", "office#sheets:2"].map((id, i) => ({
    title: "Budget.xlsx",
    closest: () => ({ getAttribute: (key: string) => key === "data-panel-tab" ? id : i ? "Sheets" : "Files" }),
    getAttribute: (key: string) => key === "aria-selected" && i === 2 ? "true" : "false",
  }));
  const doc = { querySelectorAll: (s: string) => s.includes("data-panel-tab") ? tabs : [], querySelector: () => null };
  const pick = (title: string, id?: string) => JSON.parse(Function("document", "return " + panelFacts(title, id))(doc)).tab;
  expect(pick("Budget.xlsx", "office#sheets")).toBe("office#sheets:2");
  expect(pick("Sheets")).toBe("office#sheets:2");
  expect(pick("Budget.xlsx")).toBe("office#sheets:2");
  expect(pick("Files")).toBe("files");
  expect(pick("Budget.xlsx", "media#video")).toBeUndefined();
});
