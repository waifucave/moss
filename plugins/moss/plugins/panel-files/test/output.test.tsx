import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { fakeApi, fakeCore, runtimeWith, settle, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { FilesEntry } from "../client/entry";

afterEach(cleanup);
const id = "r.6.abc-stdout.txt.s.code";

function show(read: (p: { id: string; whole: boolean; offset: number; piece: number }) => unknown) {
  const core = fakeCore({ "library.read": read });
  const api = fakeApi({});
  render(<TestLayer runtime={runtimeWith({ api: () => api, core: () => core })}><FilesEntry props={{ session: "s.code", outputId: id }} /></TestLayer>);
  return core;
}

test("50 MiB of text opens one bounded page at a time, with direct access to the end and no lost UTF-8 characters", async () => {
  const size = 50 * 1024 * 1024;
  const core = show((p) => {
    expect(p.id).toBe(id);
    expect(p.whole).toBe(true);
    expect(p.piece).toBeLessThan(128 * 1024);
    const bytes = Buffer.alloc(Math.min(size - p.offset, p.piece), 97);
    if (!p.offset) bytes.write("🍏", 65_535);
    if (p.offset === 65_536) Buffer.from("🍏").copy(bytes, 0, 1);
    if (p.offset + p.piece >= size) bytes.write("tail", bytes.length - 4);
    return { name: "abc-stdout.txt", size, dataBase64: bytes.toString("base64") };
  });
  await act(() => settle());
  const text = () => document.querySelector("pre")?.textContent;
  expect(core.calls).toHaveLength(1);
  expect(text()?.endsWith("🍏")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await act(() => settle());
  expect(text()).toBe("a".repeat(65_536 - 3));
  fireEvent.click(screen.getByRole("button", { name: "Last page" }));
  await act(() => settle());
  expect(text()?.endsWith("tail")).toBe(true);
  expect(core.calls).toHaveLength(3);
});

test("an unavailable environment explains the empty view and a new press reads again", async () => {
  let away = true;
  show(() => away ? { why: "Studio is offline." } : { name: "abc-stdout.txt", size: 2, dataBase64: "b2s=" });
  await act(() => settle());
  expect(screen.getByText("Studio is offline.")).toBeTruthy();
  away = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(() => settle());
  expect(document.querySelector("pre")?.textContent).toBe("ok");
});
