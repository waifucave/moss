// What the window probes say when a page doesn't come (window.ts): the page that stood there instead, in names of parts and
// states, so that one failure on a runner tells a lost press from a page that waits.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Window } from "./window";

// The document is the desktop app's own test library's: the scripts have none.
const { GlobalRegistrator } = createRequire(join(import.meta.dir, "../../apps/desktop/package.json"))("@happy-dom/global-registrator") as { GlobalRegistrator: { register(): void; unregister(): Promise<void> } };

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

/** One document stands for the shell's page and the window's root: what the probe reads is evaluated in it. */
const cdp = {
  documents: async () => [{ session: "page", url: "", text: "" }],
  centerOf: async () => ({ x: 1, y: 1 }),
  mainPage: () => "root",
  evaluate: async (_session: string, code: string) => {
    if (code.includes(".cv-start__field:enabled")) throw new Error("Error: not painted: the field");
    return code.startsWith("new Promise") ? true : (0, eval)(code) as unknown;
  },
};
async function missing(html: string): Promise<string> {
  document.body.innerHTML = html;
  const w = await Window.ready(cdp as never, "code");
  return w.paint("document.querySelector('.cv-start__field:enabled')?.clientWidth").then(() => "", (e: Error) => e.message);
}

test("the start page stands there: its name, no field, and no text of the page", async () => {
  const said = await missing('<button class="cl-sidebar__action">New session</button><div data-moss-spot="main" data-moss-key="start"><p>private words</p></div><div id="moss-page" hidden></div>');
  expect(said).toContain("not painted: the field");
  expect(said).toContain('"page":"start"');
  expect(said).toContain('"field":"none"');
  expect(said).toContain('"guide":"none"');
  expect(said).not.toContain("private words");
});

test("a page still unanswered, a field that is off, and the guide over the window are each named", async () => {
  expect(await missing('<div data-moss-spot="main" data-moss-key="new" data-moss-pending=""></div>')).toContain('"unanswered":["main:new"]');
  const off = await missing('<div data-moss-spot="main" data-moss-key="new"><textarea class="cv-start__field" disabled></textarea></div><div id="moss-page"><section data-moss-welcome-step="providers"></section></div>');
  expect(off).toContain('"disabled":true');
  expect(off).toContain('"guide":"providers"');
});
