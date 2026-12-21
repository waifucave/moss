import { afterEach, expect, test } from "bun:test";
import { cleanup, render, screen } from "@testing-library/react";
import { Header } from "../client/commands";
import { appById } from "../shared/apps";
import { live, world } from "./world";
import { motionWorld } from "./motion-world";

afterEach(() => {
  cleanup();
  for (const ctl of live.splice(0)) ctl.dispose();
});

for (const id of ["filmcraft", "effectcraft"] as const) {
  test(`${id} keeps project actions named and distinct while the editor is busy`, async () => {
    const { ctl } = id === "filmcraft" ? await world({}) : await motionWorld({});
    const app = appById(id)!;
    const { rerender } = render(<Header app={app} ctl={ctl} view={ctl.view} />);
    const actions = [["Open…", "folder-open"], ["Import…", "import-file"], ["Save", "save"], ["Save as…", "save-as"]] as const;
    for (const [label, icon] of actions) {
      const button = screen.getByRole("button", { name: label }) as HTMLButtonElement;
      expect(button.disabled).toBe(false);
      expect(button.title).toBe(label);
      expect(button.querySelector("svg")?.getAttribute("data-moss-icon")).toBe(icon);
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
    const { name: _name, ...unnamed } = ctl.view;
    rerender(<Header app={app} ctl={ctl} view={{ ...unnamed, busy: "Opening…" }} />);
    expect(document.querySelector(".media__name")?.textContent).toBe("Untitled");
    for (const [name] of actions) expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  });
}
