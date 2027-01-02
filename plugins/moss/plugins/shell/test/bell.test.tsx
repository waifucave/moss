import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Bell, waitedWords, waitingPlace } from "../client/Bell";

afterEach(cleanup);
const now = Date.now();
const ROWS = [
  { id: "a", open: "a", title: "Oak table", since: now - 5 * 60_000 },
  { id: "b", open: "b-side", title: "Shop page", since: now - 60_000, side: true as const },
];
const mount = (o: Partial<Parameters<typeof Bell>[0]> = {}) => { const onGo = mock((_id: string) => undefined); return { onGo, ...render(<Bell waiting={ROWS} notices={false} overSidebar onGo={onGo} {...o} />) }; };
const rows = () => [...document.querySelectorAll(".cl-bell__row")].map((e) => [...e.children].map((c) => c.textContent));

describe("the bell while a card waits", () => {
  test("a plugin the person added has its row, and a press asks it in Settings; a session's leads to the session", () => {
    const { onGo } = mount({ waiting: [{ id: "card:card_1", open: "card:card_1", title: "Turn on a plugin?", since: now - 60_000 }, ...ROWS] });
    fireEvent.click(screen.getByRole("button", { name: "Needs you (3)" }));
    fireEvent.click(screen.getByText("Turn on a plugin?"));
    expect(onGo.mock.calls).toEqual([["card:card_1"]]);
    const cards = [{ id: "card_1", kind: "plugin-ok" }, { id: "card_2", kind: "change", subject: "device-add" }, { id: "card_3", kind: "change", subject: "computer-level" }];
    expect(["card:card_1", "card:card_2", "card:card_3", "s_1"].map((o) => waitingPlace(o, cards))).toEqual([
      { route: "settings", params: { section: "plugins", card: "card_1" } }, { route: "settings", params: { section: "devices", card: "card_2" } },
      { route: "settings", params: { card: "card_3" } }, { route: "agent", params: { session: "s_1" } },
    ]);
  });

  test("its list holds the sessions that wait; a press goes to one, a side chat's to the side chat, and closes it", () => {
    const { onGo } = mount();
    const bell = screen.getByRole("button", { name: "Needs you (2)" });
    expect([bell.hasAttribute("data-waits"), bell.getAttribute("aria-expanded"), rows()]).toEqual([true, "false", []]);
    fireEvent.click(bell);
    expect(rows()).toEqual([["Oak table", "5m"], ["Shop page", "In a side chat · 1m"]]);
    fireEvent.click(screen.getByText("Shop page"));
    expect([onGo.mock.calls, rows()]).toEqual([[["b-side"]], []]);
  });

  test("a press elsewhere, one into a card's own frame, and Escape close it", () => {
    mount();
    const bell = screen.getByRole("button", { name: "Needs you (2)" });
    const frame = document.body.appendChild(document.createElement("iframe"));
    for (const away of [() => fireEvent.pointerDown(document.body), () => { frame.focus(); fireEvent.blur(window); }, () => fireEvent.keyDown(bell, { key: "Escape" })]) {
      fireEvent.click(bell);
      expect(rows()).toHaveLength(2);
      away();
      expect(rows()).toEqual([]);
    }
    frame.remove();
  });

  test("open when its last request is answered elsewhere, the next request doesn't bring the list up by itself", () => {
    const { rerender, onGo } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Needs you (2)" }));
    rerender(<Bell waiting={[]} notices={false} overSidebar onGo={onGo} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<Bell waiting={ROWS} notices={false} overSidebar onGo={onGo} />);
    expect([screen.getByRole("button", { name: "Needs you (2)" }).getAttribute("aria-expanded"), rows()]).toEqual(["false", []]);
  });

  test("with the sidebar hidden a press goes to the one that waited longest, not the one in front", () => {
    const { onGo } = mount({ overSidebar: false, shown: "a" });
    fireEvent.click(screen.getByRole("button", { name: "Needs you (2)" }));
    expect([onGo.mock.calls, rows()]).toEqual([[["b-side"]], []]);
  });

  test("notices alone keep it there without a dot, and its list says when they are back; nothing at all, no bell", () => {
    const { rerender } = mount({ waiting: [], notices: true });
    const bell = screen.getByRole("button", { name: "Notices" });
    expect(bell.hasAttribute("data-waits")).toBe(false);
    fireEvent.click(bell);
    expect(document.querySelector(".cl-bell__panel")!.textContent).toBe("Notices are back once the approval is answered.");
    rerender(<Bell waiting={[]} notices={false} overSidebar onGo={() => undefined} />);
    expect(document.querySelector(".cl-bell")).toBeNull();
  });

  test("a notice nobody has seen has its dot here too, as on the app's own bell", () => {
    const { rerender } = mount({ waiting: [], notices: true, fresh: true });
    const bell = screen.getByRole("button", { name: "Notices" });
    expect([bell.hasAttribute("data-new"), bell.hasAttribute("data-waits")]).toEqual([true, false]);
    rerender(<Bell waiting={[]} notices overSidebar onGo={() => undefined} />);
    expect(bell.hasAttribute("data-new")).toBe(false);
  });

  test("a routine's run says since when, with the day when it was another one", () => {
    const night = new Date(); night.setHours(3, 10, 0, 0);
    const noon = new Date(night); noon.setHours(12);
    const run = { id: "r", open: "r", title: "Nightly check", since: night.getTime(), routine: true as const };
    expect(waitedWords(run, noon.getTime())).toMatch(/^since \D*3[:.]10/);
    expect(waitedWords(run, noon.getTime() + 24 * 60 * 60_000)).not.toBe(waitedWords(run, noon.getTime()));
    expect(waitedWords({ ...run, routine: undefined as never, since: now }, now)).toBe("now");
  });
});
