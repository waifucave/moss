// The question before a panel with unsaved work closes: it reads the hold the core already tells the shell (`child-hold`),
// and a panel whose frame, or a frame under it, holds is asked about; "Keep open" keeps it, "Close anyway" closes it.
import { emitLayerMessage, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCloseGuard } from "../client/close-guard";
import { PanelHost } from "../client/PanelHost";
import type { PanelView } from "../client/panel-types";

afterEach(cleanup);

/** A view whose content is a plugin frame, with the mount the core tells its hold by. */
const framed = (id: string, title: string, mount: string): PanelView => ({
  id,
  title,
  content: <iframe data-moss-entry={`test#${id}`} data-moss-mount={mount} title={title} />,
});

/** The shell's own wiring in small: a close mark per panel, which asks the guard about the panel's frame first. */
function Guarded({ views, onClose }: { views: PanelView[]; onClose: (id: string) => void }) {
  const guard = useCloseGuard();
  const row = (
    <div>
      {views.map((v) => (
        <button key={v.id} type="button" aria-label={`Close ${v.title}`} onClick={() => guard.request(v.title, document.querySelector(`[data-view="${v.id}"]`), () => onClose(v.id))} />
      ))}
    </div>
  );
  return (
    <>
      <PanelHost kind="coding" views={views} front={views[0]?.id ?? null} row={row} options={null} />
      {guard.dialog}
    </>
  );
}

async function mount(views: PanelView[], onClose = mock((_id: string) => undefined)) {
  const runtime = runtimeWith({});
  render(
    <TestLayer runtime={runtime}>
      <Guarded views={views} onClose={onClose} />
    </TestLayer>,
  );
  await act(() => settle(4));
  return onClose;
}

const hold = (child: string, held: boolean) => act(async () => emitLayerMessage({ type: "child-hold", child, held }));
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const asked = () => screen.queryByRole("alertdialog");

describe("closing a panel that holds unsaved work", () => {
  test("a panel that holds asks first; Keep open keeps it, with the focus on Keep open", async () => {
    const onClose = await mount([framed("terminal", "Terminal", "m1")]);
    await hold("m1", true);
    press("Close Terminal");
    expect(asked()?.textContent).toContain("Close Terminal? It has changes that aren't saved.");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep open" }));
    press("Keep open");
    expect(asked()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("Escape keeps it open too", async () => {
    const onClose = await mount([framed("terminal", "Terminal", "m1")]);
    await hold("m1", true);
    press("Close Terminal");
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(asked()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("Close anyway closes it", async () => {
    const onClose = await mount([framed("terminal", "Terminal", "m1")]);
    await hold("m1", true);
    press("Close Terminal");
    press("Close anyway");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith("terminal");
    expect(asked()).toBeNull();
  });

  test("a panel that holds nothing closes at once, and another panel's hold doesn't ask for it", async () => {
    const onClose = await mount([framed("terminal", "Terminal", "m1"), framed("browser", "Browser", "m2")]);
    await hold("m2", true);
    press("Close Terminal");
    expect(asked()).toBeNull();
    expect(onClose).toHaveBeenCalledWith("terminal");
  });

  test("a frame under the panel's frame that holds counts (the core tells the panel's frame it holds)", async () => {
    const onClose = await mount([{ id: "files", title: "Files", content: <div><iframe data-moss-mount="m3" title="a" /></div> }]);
    await hold("m3", true);
    press("Close Files");
    expect(asked()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("a hold that cleared (letting go, a reload, the layer stopping) closes without asking", async () => {
    const onClose = await mount([framed("terminal", "Terminal", "m1")]);
    for (const clear of [
      () => hold("m1", false),
      () => act(async () => emitLayerMessage({ type: "child-reload", child: "m1", url: "moss-plugin://x/?mount=m1" })),
      () => act(async () => emitLayerMessage({ type: "child-gone", child: "m1", reason: "its layer stopped" })),
    ]) {
      await hold("m1", true);
      await clear();
      press("Close Terminal");
      expect(asked()).toBeNull();
    }
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
