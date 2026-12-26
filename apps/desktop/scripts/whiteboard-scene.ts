// pictures-code, full_window_scenes=whiteboard. Use the actual tools, not a stand-in for the canvas.
import type { Cdp } from "../../../scripts/acceptance/cdp";

export async function whiteboardScene({ cdp, press, shoot, doc }: {
  cdp: Cdp;
  press(what: string, selector: string, text?: string): Promise<void>;
  shoot(name: string, ready?: () => Promise<unknown>): Promise<void>;
  doc(selector: string): Promise<{ session: string } | undefined>;
}) {
  await press("the panel", "button.cl-panel-toggle[aria-label=Panel]");
  if (await doc("[data-more-panels]")) await press("More", "[data-more-panels]");
  await press("Whiteboard", '[data-panel-option="whiteboard#whiteboard"]');
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (selector: string) => {
    for (const limit = Date.now() + 30000; Date.now() < limit; ) {
      const d = await doc(selector);
      if (d) return d.session;
      await wait(250);
    }
    throw new Error("Missing " + selector);
  };
  const id = await until(".wb-plane");
  const read = <T>(js: string) => cdp.evaluate(id, js) as Promise<T>;
  const box = () => read<{ width: number; height: number; x: number; y: number }>("document.querySelector('.wb-plane').getBoundingClientRect().toJSON()");
  const size = async () => {
    const r = await box();
    const result = await read<{ scale: number; left: number; right: number }>(`(() => {
      const g = document.querySelector(".wb-plane > g"), box = g.getBoundingClientRect();
      return { scale: g.getCTM().a, left: box.left, right: box.right };
    })()`);
    console.log("whiteboard panel", r.width, result);
    if (result.scale > 1 || result.left < r.x - 1 || result.right > r.x + r.width + 1) throw new Error("The board did not fit");
  };
  await shoot("whiteboard-empty-narrow", size);
  await press("Fill", "[data-panel-expand]");
  await shoot("whiteboard-empty-wide", size);
  const r = await box();
  if (r.width < 850) throw new Error("The panel did not expand");
  const click = async (selector: string) => {
    const ok = await read<boolean>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) throw new Error("Missing " + selector);
    await wait(100);
  };
  const button = (name: string) => click(`button[aria-label="${name}"]`);
  const at = async (x: number, y: number) => {
    await cdp.click(id, r.x + r.width / 2 + x, r.y + r.height / 2 + y);
    await wait(120);
  };
  const write = async (tool: string, x: number, y: number, text: string, color?: string) => {
    await button(tool);
    await at(x, y);
    if (tool !== "Note" && tool !== "Text") await button("Edit text");
    await until(".wb-label");
    await cdp.send("Input.insertText", { text }, id);
    await read("document.querySelector('.wb-label').blur()");
    await wait(100);
    if (color) await button(color);
  };
  await write("Text", 0, -250, "Reading room");
  await write("Rectangle", -254, -104, "Book returns");
  await write("Rectangle", 0, -104, "Front desk", "Mint");
  await write("Ellipse", 254, -104, "Shelves");
  await write("Note", -224, 116, "Leave room for the book cart");
  await write("Note", 0, 116, "A new lamp for the long table", "Lilac");
  await write("Note", 224, 116, "Move the maps near the window", "Rose");
  for (const [a, b] of [[-254, 0], [0, 254]] as const) {
    await button("Arrow"); await at(a, -104); await at(b, -104);
  }
  await at(-370, 220);
  await button("Fit drawing");
  if (!(await read<boolean>("document.querySelectorAll('[data-object]').length === 9 && document.querySelector('.wb-plane').textContent.includes('Front desk')"))) throw new Error("The diagram did not appear");
  await shoot("whiteboard-full-wide", size);
  await press("Split", "[data-panel-expand]");
  await shoot("whiteboard-full-narrow", size);
  await button("Zoom in");
  const chosen = await read<string>("document.querySelector('.wb-zoom').textContent");
  await press("Fill", "[data-panel-expand]");
  if (chosen !== await read<string>("document.querySelector('.wb-zoom').textContent")) throw new Error("Resizing changed the person's zoom");
  await press("Split", "[data-panel-expand]");
  await button("Fit drawing");
  await size();
}
