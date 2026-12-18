// `useCloseGuard` on its own: with no UI runtime in the document nothing can hold, so a request goes ahead at once; with a
// runtime and a held frame the question is still asked.
import { emitLayerMessage, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useCloseGuard } from "../client/close-guard";

afterEach(cleanup);

function Probe({ proceed }: { proceed: () => void }) {
  const guard = useCloseGuard();
  return (
    <div>
      <div data-moss-mount="m1" id="frame" />
      <button type="button" onClick={() => guard.request("Terminal", document.getElementById("frame"), proceed)}>ask</button>
      {guard.dialog}
    </div>
  );
}

describe("the close guard", () => {
  test("with no UI runtime it holds nothing: a request proceeds at once and no question shows", () => {
    const proceed = mock(() => undefined);
    const quiet = console.error;
    console.error = () => undefined;
    try {
      render(<Probe proceed={proceed} />);
      act(() => screen.getByRole("button", { name: "ask" }).click());
    } finally {
      console.error = quiet;
    }
    expect(proceed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("with a runtime and a held frame the question is asked, and the request waits", async () => {
    const proceed = mock(() => undefined);
    render(
      <TestLayer runtime={runtimeWith({})}>
        <Probe proceed={proceed} />
      </TestLayer>,
    );
    await act(() => settle(4));
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m1", held: true }));
    act(() => screen.getByRole("button", { name: "ask" }).click());
    expect(screen.queryByRole("alertdialog")).not.toBeNull();
    expect(proceed).not.toHaveBeenCalled();
  });

  test("a frame whose hold survives a quit is nothing to ask about: the request goes ahead at once", async () => {
    const proceed = mock(() => undefined);
    render(
      <TestLayer runtime={runtimeWith({})}>
        <Probe proceed={proceed} />
      </TestLayer>,
    );
    await act(() => settle(4));
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m1", held: true }));
    await act(async () => emitLayerMessage({ type: "child-hold", child: "m1", held: true, survivesQuit: true }));
    act(() => screen.getByRole("button", { name: "ask" }).click());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(proceed).toHaveBeenCalledTimes(1);
  });
});
