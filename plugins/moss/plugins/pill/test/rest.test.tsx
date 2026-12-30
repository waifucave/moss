// The pill rests off the screen until it is called: it goes with Escape, and by itself a few seconds after it was left, never while
// something typed is in it, its menu is open, the pointer is on it or the caret in it; and what was begun stays in the field.
import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { DispatchPill, type DispatchPillProps } from "../src/ui/DispatchPill";
import { KEEP_SETTING, LEFT_MS, useKeep, useLeaves } from "../src/ui/rest";
import { mockSealedKit } from "../src/mock-kit";
import { SealedKitContext } from "../src/ui/sealed";
import { ALPHA, SEALED, TARGETS } from "../src/fixtures";

afterEach(() => { cleanup(); jest.useRealTimers(); });

const kit = mockSealedKit(SEALED);
const still = { now: () => 0, requestFrame: () => 0, cancelFrame: () => {} };
function called(extra: Partial<DispatchPillProps> = {}) {
  jest.useFakeTimers();
  const onLeave = mock(() => {});
  const view = render(
    <SealedKitContext.Provider value={kit}>
      <DispatchPill target={ALPHA} targets={TARGETS} timers={still} onLeave={onLeave} {...extra} />
    </SealedKitContext.Provider>,
  );
  const pass = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
  return { onLeave, pass, field: screen.getByLabelText("Message Alpha") as HTMLTextAreaElement, shell: view.container.querySelector(".clp-shell") as HTMLElement };
}

describe("the called pill", () => {
  test("goes by itself a few seconds after it was called and left alone", () => {
    const pill = called();
    pill.pass(LEFT_MS - 100);
    expect(pill.onLeave).not.toHaveBeenCalled();
    pill.pass(200);
    expect(pill.onLeave).toHaveBeenCalledTimes(1);
  });

  test("stays while something typed is in it, and goes once it is gone", () => {
    const pill = called();
    fireEvent.change(pill.field, { target: { value: "half a thought" } });
    pill.pass(LEFT_MS * 3);
    expect(pill.onLeave).not.toHaveBeenCalled();
    fireEvent.change(pill.field, { target: { value: "" } });
    pill.pass(LEFT_MS + 100);
    expect(pill.onLeave).toHaveBeenCalledTimes(1);
  });

  test("goes with Escape at once, and what was begun stays in the field", () => {
    const pill = called();
    fireEvent.change(pill.field, { target: { value: "half a thought" } });
    fireEvent.keyDown(pill.field, { key: "Escape" });
    expect(pill.onLeave).toHaveBeenCalledTimes(1);
    expect(pill.field.value).toBe("half a thought");
  });

  test("kept on the screen, nothing makes it go", () => {
    const pill = called({ onLeave: undefined });
    fireEvent.keyDown(pill.field, { key: "Escape" });
    pill.pass(LEFT_MS * 3);
    expect(pill.onLeave).not.toHaveBeenCalled();
  });
});

describe("the wait and the setting", () => {
  test("coming back before the wait is over starts it again", () => {
    jest.useFakeTimers();
    const leave = mock(() => {});
    const { rerender } = renderHook(({ left }: { left: boolean }) => useLeaves(leave, left), { initialProps: { left: true } });
    act(() => { jest.advanceTimersByTime(LEFT_MS - 10); });
    rerender({ left: false });
    act(() => { jest.advanceTimersByTime(LEFT_MS * 2); });
    expect(leave).not.toHaveBeenCalled();
    rerender({ left: true });
    act(() => { jest.advanceTimersByTime(LEFT_MS - 10); });
    expect(leave).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(20); });
    expect(leave).toHaveBeenCalledTimes(1);
  });

  test("unset or unreadable counts as off; a change is followed", async () => {
    let value: unknown;
    let changed: (() => void) | undefined;
    const settings = { get: async (key: string) => { expect(key).toBe(KEEP_SETTING); return value; }, watch: (_: string, fn: () => void) => { changed = fn; return () => {}; } };
    const { result } = renderHook(() => useKeep(settings as never));
    expect(result.current).toBeUndefined();
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toBe(false);
    value = true;
    await act(async () => { changed!(); await Promise.resolve(); });
    expect(result.current).toBe(true);
    const broken = { get: async () => { throw new Error("no"); }, watch: () => () => {} };
    const other = renderHook(() => useKeep(broken as never));
    await act(async () => { await Promise.resolve(); });
    expect(other.result.current).toBe(false);
  });
});
