// The sidebar's width: 323 px by default, its edge a drag handle, the width the person set kept (one value, told once on release) and
// drawn again at the next start. Geometry is a stub (the test document lays nothing out).
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { keptSidebarWidthOf, SIDEBAR_DEFAULT, defaultSidebarWidth, sidebarLimits } from "../client/SidebarResize";
import { BotTab, Window, type WindowProps } from "../client/Window";

const proto = HTMLElement.prototype as unknown as { getBoundingClientRect: () => DOMRect };
const was = proto.getBoundingClientRect;
let winWidth = 1512;
beforeEach(() => {
  winWidth = 1512;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const width = this.classList.contains("cl-window") ? winWidth : 0;
    return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});
afterEach(() => {
  cleanup();
  proto.getBoundingClientRect = was;
});

/** A window whose sidebar is the stock one (`.cl-sidebar`), shown unless asked. */
function frame(props: Partial<WindowProps> = {}, hidden = false) {
  return (
    <Window sidebar={<nav className="cl-sidebar">sidebar</nav>} sidebarHidden={hidden} onShowSidebar={() => undefined} title="T" {...props}>
      <BotTab conversation={<div>conversation</div>} composer={<div>composer</div>} />
    </Window>
  );
}
const win = () => document.querySelector(".cl-window") as HTMLElement;
const handle = () => document.querySelector<HTMLElement>('[data-divider="sidebar"]');
const drawn = () => win().style.getPropertyValue("--cl-sidebar-w");
const pointer = (el: Element, type: "pointerdown" | "pointermove" | "pointerup", clientX: number) => fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }));

describe("the sidebar's width", () => {
  test("is 323 px when the person has kept none", () => {
    expect(SIDEBAR_DEFAULT).toBe(323);
    render(frame());
    expect(drawn()).toBe("323px");
    expect(handle()!.getAttribute("aria-valuenow")).toBe("323");
    expect(handle()!.getAttribute("aria-label")).toBe("Resize the sidebar");
  });

  test("a smaller window's default leaves the conversation, its overview and a panel their room", () => {
    expect([1920, 1512, 1440, 1280, 1024].map(defaultSidebarWidth)).toEqual([323, 323, 305, 264, 264]);
  });

  test("a kept width is drawn as it was kept", () => {
    render(frame({ sidebarKept: 340 }));
    expect(drawn()).toBe("340px");
    expect(handle()!.getAttribute("aria-valuenow")).toBe("340");
  });

  test("a drag sets it and tells the width once, on release; a double click goes back to the default and keeps none", () => {
    const keep = mock((_px: number | undefined) => undefined);
    render(frame({ onSidebarKept: keep }));
    pointer(handle()!, "pointerdown", 323);
    pointer(handle()!, "pointermove", 423); // the edge moved right 100: 423
    expect(drawn()).toBe("423px");
    expect(keep).not.toHaveBeenCalled();
    pointer(handle()!, "pointerup", 423);
    expect(keep.mock.calls).toEqual([[423]]);
    fireEvent.doubleClick(handle()!);
    expect(drawn()).toBe("323px");
    expect(keep.mock.calls.at(-1)).toEqual([undefined]);
  });

  test("the arrow keys move it 16 px, told when the key is released", () => {
    const keep = mock((_px: number | undefined) => undefined);
    render(frame({ onSidebarKept: keep }));
    fireEvent.keyDown(handle()!, { key: "ArrowRight" });
    expect(drawn()).toBe("339px");
    fireEvent.keyUp(handle()!, { key: "ArrowRight" });
    expect(keep.mock.calls).toEqual([[339]]);
  });

  test("a hidden sidebar and a narrow window have no handle", () => {
    render(frame({}, true));
    expect(handle()).toBeNull();
    cleanup();
    winWidth = 700;
    render(frame());
    expect(handle()).toBeNull();
  });

  test("the default gives way in a small window, as a kept width does: never more than 40% of it", () => {
    winWidth = 600;
    const { unmount } = render(frame());
    expect(drawn()).toBe("240px");
    unmount();
    winWidth = 780;
    render(frame({ sidebarKept: 340 }));
    expect(drawn()).toBe("312px");
  });

  test("the limits: 208 to 480 px, so that the bell stands inside it, and never more than 40% of the window; a stored value counts only in range", () => {
    expect(sidebarLimits(1440)).toEqual({ min: 208, max: 480 });
    expect(sidebarLimits(1024)).toEqual({ min: 208, max: 409 });
    expect([keptSidebarWidthOf(300), keptSidebarWidthOf(199), keptSidebarWidthOf(481), keptSidebarWidthOf("300"), keptSidebarWidthOf(undefined)]).toEqual([300, undefined, undefined, undefined, undefined]);
    // One kept from before, when it could be 200, counts and is drawn at the least there is now.
    winWidth = 1440;
    render(frame({ sidebarKept: 200 }));
    expect([keptSidebarWidthOf(200), drawn()]).toEqual([200, "208px"]);
  });
});
